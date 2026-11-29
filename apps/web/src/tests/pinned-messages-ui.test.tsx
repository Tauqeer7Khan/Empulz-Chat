import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceShell } from "../views/workspace-shell";
import { queryClient } from "../lib/query-client";
import {
  messageKeys,
  pinKeys,
  type ChannelMessageCache,
  type MessageDto,
} from "../lib/message-cache";
import type { ChannelDto, WorkspaceDto } from "../lib/workspace-api";
import { useAuthStore } from "../stores/auth";
import { handleRealtimeFrame } from "../stores/realtime";
import { useUiStore } from "../stores/ui";

const USER_1 = {
  id: "u-1",
  email: "alice@example.com",
  displayName: "Alice Tester",
  avatarUrl: null,
};

const USER_2 = {
  id: "u-2",
  email: "bob@example.com",
  displayName: "Bob Builder",
  avatarUrl: null,
};

const WS_ID = "01936b8e-7c00-7000-8000-000000000010";
const CH_ID = "01936b8e-7c00-7000-8000-000000000020";
const MSG_PINNED = "01936b8e-7c00-7000-8000-000000000100";
const MSG_UNPINNED = "01936b8e-7c00-7000-8000-000000000101";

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
  lastMessageId: MSG_UNPINNED,
  lastMessageAt: "2026-11-29T07:00:00.000Z",
  lastReadMessageId: MSG_UNPINNED,
};

const PINNED_MSG_FIXTURE: MessageDto = {
  id: MSG_PINNED,
  channelId: CH_ID,
  authorId: USER_2.id,
  author: { displayName: USER_2.displayName },
  kind: "user",
  body: "Pinned runbook link",
  pinnedAt: "2026-11-29T06:55:00.000Z",
  pinnedBy: USER_1.id,
  pinnedByName: USER_1.displayName,
  createdAt: "2026-11-29T06:50:00.000Z",
  editedAt: null,
  deletedAt: null,
  reactions: [],
  mentions: [],
  attachments: [],
  unfurls: [],
};

const UNPINNED_MSG_FIXTURE: MessageDto = {
  id: MSG_UNPINNED,
  channelId: CH_ID,
  authorId: USER_1.id,
  author: { displayName: USER_1.displayName },
  kind: "user",
  body: "Regular chat message",
  pinnedAt: null,
  pinnedBy: null,
  pinnedByName: null,
  createdAt: "2026-11-29T07:00:00.000Z",
  editedAt: null,
  deletedAt: null,
  reactions: [],
  mentions: [],
  attachments: [],
  unfurls: [],
};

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

describe("Phase 3.2 Pinned Messages Web UI Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    useAuthStore.setState({ status: "authed", user: USER_1, accessToken: "token" });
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
    vi.unstubAllGlobals();
  });

  function stubDefaultFetch(options?: {
    pinnedMessages?: MessageDto[];
    onPin?: (id: string) => void;
    onUnpin?: (id: string) => void;
  }) {
    let pins = [...(options?.pinnedMessages ?? [PINNED_MSG_FIXTURE])];

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        const u = String(url);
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
                role: "member",
                joinedAt: "2026-11-01",
              },
              {
                id: USER_2.id,
                displayName: USER_2.displayName,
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
          return makeJsonResponse({ pinnedMessages: pins });
        }
        if (u.endsWith(`/messages/${MSG_UNPINNED}/pin`) && init?.method === "POST") {
          options?.onPin?.(MSG_UNPINNED);
          const pinned: MessageDto = {
            ...UNPINNED_MSG_FIXTURE,
            pinnedAt: new Date().toISOString(),
            pinnedBy: USER_1.id,
            pinnedByName: USER_1.displayName,
          };
          pins = [pinned, ...pins];
          return makeJsonResponse({ ok: true, message: pinned });
        }
        if (u.endsWith(`/messages/${MSG_PINNED}/pin`) && init?.method === "DELETE") {
          options?.onUnpin?.(MSG_PINNED);
          pins = pins.filter((m) => m.id !== MSG_PINNED);
          return makeJsonResponse({ ok: true, messageId: MSG_PINNED });
        }
        if (u.includes(`/channels/${CH_ID}/messages`) && (!init?.method || init.method === "GET")) {
          return makeJsonResponse({
            messages: [PINNED_MSG_FIXTURE, UNPINNED_MSG_FIXTURE],
            hasMore: false,
          });
        }
        return makeJsonResponse({});
      }),
    );
  }

  it("renders header pin badge count, opens PinnedMessagesDrawer, jumps to message, and pins/unpins messages", async () => {
    const pinnedCalls: string[] = [];
    const unpinnedCalls: string[] = [];
    stubDefaultFetch({
      onPin: (id) => pinnedCalls.push(id),
      onUnpin: (id) => unpinnedCalls.push(id),
    });

    renderShell();

    // Header badge renders count 1 and message shows Pinned by badge
    expect(await screen.findByTestId("channel-pins-count")).toHaveTextContent("1");
    expect(await screen.findByTestId(`pinned-badge-${MSG_PINNED}`)).toHaveTextContent(
      "Pinned by Alice Tester",
    );

    // Pin the second (unpinned) message via hover action bar
    const pinButton = screen.getByRole("button", { name: "Pin to channel" });
    fireEvent.click(pinButton);

    await waitFor(() => {
      expect(pinnedCalls).toEqual([MSG_UNPINNED]);
    });
    expect(await screen.findByTestId("channel-pins-count")).toHaveTextContent("2");
    expect(await screen.findByTestId(`pinned-badge-${MSG_UNPINNED}`)).toHaveTextContent(
      "Pinned by Alice Tester",
    );

    // Open Pinned Messages Drawer via header trigger
    fireEvent.click(screen.getByTestId("channel-pins-button"));
    const drawer = await screen.findByTestId("pinned-messages-drawer");
    expect(within(drawer).getByText("Pinned runbook link")).toBeInTheDocument();

    // Jump to message scrolls DOM element into view
    const targetEl = document.querySelector(`[data-message-id="${MSG_PINNED}"]`)!;
    const scrollSpy = vi.fn();
    targetEl.scrollIntoView = scrollSpy;
    const jumpButtons = within(drawer).getAllByRole("button", { name: "Jump to message" });
    fireEvent.click(jumpButtons[1]!);
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: "smooth", block: "center" });

    // Unpin from drawer
    fireEvent.click(
      within(drawer).getByRole("button", { name: `Unpin message from ${USER_2.displayName}` }),
    );
    await waitFor(() => {
      expect(unpinnedCalls).toEqual([MSG_PINNED]);
    });
    await waitFor(() => {
      expect(within(drawer).queryByTestId(`pinned-item-${MSG_PINNED}`)).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("channel-pins-count")).toHaveTextContent("1");
  });

  it("updates pinned state live on message.pinned and message.unpinned WS frames", async () => {
    stubDefaultFetch({ pinnedMessages: [] });
    renderShell();

    await screen.findByText("Regular chat message");
    expect(screen.queryByTestId("channel-pins-count")).not.toBeInTheDocument();

    // Simulate incoming WS message.pinned frame
    const nowIso = new Date().toISOString();
    const newlyPinned: MessageDto = {
      ...UNPINNED_MSG_FIXTURE,
      pinnedAt: nowIso,
      pinnedBy: USER_2.id,
      pinnedByName: USER_2.displayName,
    };

    handleRealtimeFrame({
      v: 1,
      type: "message.pinned",
      workspaceId: WS_ID,
      channelId: CH_ID,
      ts: nowIso,
      data: {
        channelId: CH_ID,
        message: newlyPinned,
        pinnedBy: { id: USER_2.id, displayName: USER_2.displayName },
      },
    });

    await waitFor(() => {
      expect(screen.getByTestId("channel-pins-count")).toHaveTextContent("1");
    });
    expect(screen.getByTestId(`pinned-badge-${MSG_UNPINNED}`)).toHaveTextContent(
      "Pinned by Bob Builder",
    );

    // Simulate incoming WS message.unpinned frame
    handleRealtimeFrame({
      v: 1,
      type: "message.unpinned",
      workspaceId: WS_ID,
      channelId: CH_ID,
      ts: new Date().toISOString(),
      data: { messageId: MSG_UNPINNED, channelId: CH_ID },
    });

    await waitFor(() => {
      expect(screen.queryByTestId("channel-pins-count")).not.toBeInTheDocument();
    });
    const mainCache = queryClient.getQueryData<ChannelMessageCache>(
      messageKeys.channel(WS_ID, CH_ID),
    );
    expect(mainCache?.messages.find((m) => m.id === MSG_UNPINNED)?.pinnedAt).toBeNull();
    expect(queryClient.getQueryData<MessageDto[]>(pinKeys.channel(WS_ID, CH_ID))).toEqual([]);
  });
});
