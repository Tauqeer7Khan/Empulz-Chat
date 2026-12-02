import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MessageList } from "../components/messages/message-list";
import type { CachedMessage } from "../lib/message-cache";
import * as messagesApi from "../lib/messages-api";
import { queryClient } from "../lib/query-client";
import type { WorkspaceMemberDto } from "../lib/workspace-api";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";
import { WorkspaceShell } from "../views/workspace-shell";

const noopAsync = async () => {};
const noop = () => {};

const members: WorkspaceMemberDto[] = [
  {
    id: "user-1",
    displayName: "Priya Nair",
    avatarUrl: null,
    role: "member",
    joinedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "user-2",
    displayName: "Marcus Vance",
    avatarUrl: null,
    role: "admin",
    joinedAt: "2026-01-01T00:00:00.000Z",
  },
];

const messages: CachedMessage[] = [
  {
    id: "01900000-0000-7000-8000-000000000001",
    channelId: "chan-1",
    authorId: "user-2",
    author: { displayName: "Marcus Vance" },
    kind: "user",
    body: "Older read message",
    createdAt: "2026-01-02T10:00:00.000Z",
    editedAt: null,
    deletedAt: null,
    reactions: [],
    mentions: [],
  },
  {
    id: "01900000-0000-7000-8000-000000000002",
    channelId: "chan-1",
    authorId: "user-2",
    author: { displayName: "Marcus Vance" },
    kind: "user",
    body: "First unread message",
    createdAt: "2026-01-02T10:01:00.000Z",
    editedAt: null,
    deletedAt: null,
    reactions: [],
    mentions: [],
  },
];

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-probe">{location.pathname}</div>;
}

describe("Unread views, divider, jump to first unread, and mark as unread UI", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    localStorage.clear();
    sessionStorage.clear();
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "user-1",
        email: "priya@empulz-demo.invalid",
        displayName: "Priya Nair",
        avatarUrl: null,
      },
      accessToken: "mem-access-token",
    });
    useUiStore.setState({
      sidebarOpen: true,
      drawerOpen: false,
      pinsOpen: false,
      savedItemsOpen: false,
      activeThreadParentId: null,
      searchOpen: false,
      quickSwitcherOpen: false,
      toast: null,
      mainNavFilter: "channel",
      highlightedMessageId: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders New messages divider, Jump to first unread button, and Mark as unread action", () => {
    const onMarkUnread = vi.fn();

    render(
      <MessageList
        workspaceId="ws-1"
        messages={messages}
        hasMore={false}
        isLoading={false}
        isError={false}
        isLoadingOlder={false}
        currentUserId="user-1"
        myRole="member"
        isArchived={false}
        members={members}
        initialLastReadId="01900000-0000-7000-8000-000000000001"
        hasInitialUnread={true}
        onRetryLoad={noop}
        onLoadOlder={noopAsync}
        onRetrySend={noop}
        onDiscardPending={noop}
        onSaveEdit={noopAsync}
        onDeleteMessage={noopAsync}
        onToggleReaction={noop}
        onMarkUnread={onMarkUnread}
      />,
    );

    const divider = screen.getByRole("separator", { name: "New messages" });
    expect(divider).toBeInTheDocument();
    expect(divider).toHaveAttribute("data-unread-divider", "true");

    const scrollIntoViewMock = vi.fn();
    divider.scrollIntoView = scrollIntoViewMock;

    const jumpBtn = screen.getByRole("button", { name: /Jump to first unread/i });
    fireEvent.click(jumpBtn);
    expect(scrollIntoViewMock).toHaveBeenCalled();

    const markUnreadButtons = screen.getAllByRole("button", { name: "Mark as unread" });
    fireEvent.click(markUnreadButtons[0]!);
    expect(onMarkUnread).toHaveBeenCalledWith(messages[0]);
  });

  it("renders Unreads view with excerpts and empty state", async () => {
    const listUnreadsSpy = vi
      .spyOn(messagesApi, "listUnreads")
      .mockResolvedValue({
        items: [],
        nextCursor: null,
        hasMore: false,
      })
      .mockResolvedValueOnce({
        items: [
          {
            channelId: "chan-inc",
            channelName: "incident-response",
            channelType: "public",
            isGroupDm: false,
            otherUserDisplayName: null,
            unreadCount: 3,
            mentionCount: 1,
            lastReadMessageId: null,
            latestMessageId: "msg-99",
            latestAuthorId: "user-2",
            latestAuthorDisplayName: "Marcus Vance",
            latestExcerpt: "Database latency spike on EU-West",
            latestCreatedAt: "2026-01-02T10:05:00.000Z",
          },
        ],
        nextCursor: null,
        hasMore: false,
      })
      .mockResolvedValueOnce({
        items: [],
        nextCursor: null,
        hasMore: false,
      });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/v1/workspaces") {
          return makeJsonResponse({
            workspaces: [{ id: "ws-1", name: "Empulz Demo", slug: "empulz-demo", role: "member" }],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/channels") {
          return makeJsonResponse({
            channels: [
              {
                id: "chan-inc",
                workspaceId: "ws-1",
                name: "incident-response",
                type: "public",
                topic: null,
                isArchived: false,
                isMember: true,
                hasUnread: true,
                mentionCount: 1,
              },
            ],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/members") {
          return makeJsonResponse({ members });
        }
        if (url === "/api/v1/workspaces/ws-1/presence") {
          return makeJsonResponse({ presence: {} });
        }
        return makeJsonResponse({});
      }),
    );

    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/c/chan-inc"]}>
          <Routes>
            <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const unreadsNav = await screen.findByRole("button", { name: /Unreads/i });
    fireEvent.click(unreadsNav);

    await waitFor(() => {
      expect(screen.getByText("#incident-response")).toBeInTheDocument();
      expect(screen.getByText("Database latency spike on EU-West")).toBeInTheDocument();
      expect(screen.getByText("3 unread")).toBeInTheDocument();
    });
    expect(listUnreadsSpy).toHaveBeenCalledTimes(1);

    unmount();
    queryClient.clear();

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/c/chan-inc"]}>
          <Routes>
            <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const unreadsNav2 = await screen.findByRole("button", { name: /Unreads/i });
    fireEvent.click(unreadsNav2);

    await waitFor(() => {
      expect(
        screen.getByText("All caught up! Zero unread channels in Empulz Demo."),
      ).toBeInTheDocument();
    });
  });

  it("renders Mentions & Reactions view, jumps to message on click, and shows empty state", async () => {
    vi.spyOn(messagesApi, "listMentionsReactions")
      .mockResolvedValue({
        items: [],
        nextCursor: null,
        hasMore: false,
      })
      .mockResolvedValueOnce({
        items: [
          {
            id: "mr-1",
            kind: "mention",
            channelId: "chan-inc",
            channelName: "incident-response",
            channelType: "public",
            isGroupDm: false,
            otherUserDisplayName: null,
            messageId: "msg-target-42",
            actorId: "user-2",
            actorDisplayName: "Marcus Vance",
            emoji: null,
            excerpt: "Hey @Priya Nair please check the gateway",
            occurredAt: "2026-01-02T10:06:00.000Z",
          },
          {
            id: "mr-2",
            kind: "reaction",
            channelId: "chan-inc",
            channelName: "incident-response",
            channelType: "public",
            isGroupDm: false,
            otherUserDisplayName: null,
            messageId: "msg-target-43",
            actorId: "user-2",
            actorDisplayName: "Marcus Vance",
            emoji: "🚀",
            excerpt: "Deploy succeeded",
            occurredAt: "2026-01-02T10:05:00.000Z",
          },
        ],
        nextCursor: null,
        hasMore: false,
      })
      .mockResolvedValueOnce({
        items: [],
        nextCursor: null,
        hasMore: false,
      });

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url === "/api/v1/workspaces") {
          return makeJsonResponse({
            workspaces: [{ id: "ws-1", name: "Empulz Demo", slug: "empulz-demo", role: "member" }],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/channels") {
          return makeJsonResponse({
            channels: [
              {
                id: "chan-inc",
                workspaceId: "ws-1",
                name: "incident-response",
                type: "public",
                topic: null,
                isArchived: false,
                isMember: true,
                hasUnread: false,
                mentionCount: 0,
              },
            ],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/members") {
          return makeJsonResponse({ members });
        }
        if (url === "/api/v1/workspaces/ws-1/presence") {
          return makeJsonResponse({ presence: {} });
        }
        return makeJsonResponse({});
      }),
    );

    const { unmount } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/c/chan-other"]}>
          <Routes>
            <Route
              path="/w/:workspaceId/c/:channelId"
              element={
                <>
                  <WorkspaceShell />
                  <LocationProbe />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const mentionsNav = await screen.findByRole("button", { name: /Mentions/i });
    fireEvent.click(mentionsNav);

    await waitFor(() => {
      expect(screen.getByText("Hey @Priya Nair please check the gateway")).toBeInTheDocument();
      expect(screen.getByText("reacted 🚀")).toBeInTheDocument();
    });

    const jumpButtons = screen.getAllByRole("button", { name: /Jump to message/i });
    fireEvent.click(jumpButtons[0]!);

    expect(useUiStore.getState().highlightedMessageId).toBe("msg-target-42");
    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent("/w/ws-1/c/chan-inc");
    });

    unmount();
    queryClient.clear();

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/c/chan-inc"]}>
          <Routes>
            <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const mentionsNav2 = await screen.findByRole("button", { name: /Mentions/i });
    fireEvent.click(mentionsNav2);

    await waitFor(() => {
      expect(screen.getByText("No mentions or reactions yet.")).toBeInTheDocument();
    });
  });
});
