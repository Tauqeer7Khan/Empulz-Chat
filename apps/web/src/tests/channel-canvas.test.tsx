import React from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelCanvasDrawer } from "../components/workspace/channel-canvas-drawer";
import * as canvasApi from "../lib/canvas-api";
import { ApiError } from "../lib/api-client";
import { queryClient as sharedQueryClient } from "../lib/query-client";
import type { ChannelDto, WorkspaceDto, WorkspaceMemberDto } from "../lib/workspace-api";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";
import { WorkspaceShell } from "../views/workspace-shell";

const WS_ID = "01936b8e-7c00-7000-8000-000000000010";
const CH_ID = "01936b8e-7c00-7000-8000-000000000020";
const USER_1_ID = "01936b8e-7c00-7000-8000-000000000001";
const USER_2_ID = "01936b8e-7c00-7000-8000-000000000002";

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
  isMember: true,
  archivedAt: null,
  archivedBy: null,
  isAnnouncement: false,
  slowModeSeconds: 0,
  createdBy: USER_1_ID,
  createdAt: "2026-11-01T00:00:00.000Z",
};

const MEMBERS_FIXTURE: WorkspaceMemberDto[] = [
  {
    id: USER_1_ID,
    displayName: "Alice Tester",
    avatarUrl: null,
    role: "member",
    joinedAt: "2026-11-01T00:00:00.000Z",
  },
  {
    id: USER_2_ID,
    displayName: "Bob Builder",
    avatarUrl: null,
    role: "admin",
    joinedAt: "2026-11-01T00:00:00.000Z",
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

describe("Channel Canvas Drawer & Realtime Sync", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    sharedQueryClient.clear();
    useAuthStore.setState({
      user: {
        id: USER_1_ID,
        email: "alice@example.com",
        displayName: "Alice Tester",
        avatarUrl: null,
      },
      status: "authed",
      accessToken: "mock-token",
    });
    useUiStore.setState({
      sidebarOpen: true,
      drawerOpen: false,
      pinsOpen: false,
      savedItemsOpen: false,
      canvasOpen: false,
      activeThreadParentId: null,
      searchOpen: false,
      quickSwitcherOpen: false,
      mainNavFilter: "channel",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("opens Canvas drawer from channel header without unmounting the message feed", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/workspaces/" + WS_ID + "/channels/" + CH_ID + "/canvas")) {
        return makeJsonResponse({
          canvas: {
            channelId: CH_ID,
            content: { format: "markdown-lite", text: "# Sprint Notes" },
            version: 2,
            updatedBy: USER_2_ID,
            updatedAt: "2026-12-01T10:00:00.000Z",
          },
        });
      }
      if (url.includes("/workspaces/" + WS_ID + "/channels/" + CH_ID + "/messages")) {
        return makeJsonResponse({
          messages: [
            {
              id: "msg-1",
              channelId: CH_ID,
              seq: 1,
              authorId: USER_1_ID,
              author: { displayName: "Alice Tester" },
              kind: "user",
              body: "Message feed stays mounted",
              parentId: null,
              replyCount: 0,
              lastReplyAt: null,
              pinnedAt: null,
              pinnedBy: null,
              pinnedByName: null,
              createdAt: "2026-12-01T09:00:00.000Z",
              editedAt: null,
              deletedAt: null,
              reactions: [],
              mentions: [],
              specialMentions: [],
              parsedMentions: [],
              unfurls: [],
              attachments: [],
            },
          ],
          hasMore: false,
          lastReadMessageId: null,
        });
      }
      if (url.includes("/workspaces/" + WS_ID + "/channels/" + CH_ID + "/pins")) {
        return makeJsonResponse({ messages: [] });
      }
      if (url.includes("/workspaces/" + WS_ID + "/channels/" + CH_ID + "/scheduled-messages")) {
        return makeJsonResponse({ items: [] });
      }
      if (
        url.includes("/workspaces/" + WS_ID + "/channels/" + CH_ID + "/notification-preference")
      ) {
        return makeJsonResponse({ level: "all" });
      }
      if (url.includes("/workspaces/" + WS_ID + "/channels")) {
        return makeJsonResponse({ channels: [CHANNEL_FIXTURE] });
      }
      if (url.includes("/workspaces/" + WS_ID + "/members")) {
        return makeJsonResponse({ members: MEMBERS_FIXTURE });
      }
      if (url.includes("/workspaces/" + WS_ID + "/presence")) {
        return makeJsonResponse({ onlineUserIds: [USER_1_ID] });
      }
      if (url.includes("/workspaces/" + WS_ID + "/saved")) {
        return makeJsonResponse({ items: [] });
      }
      if (url.endsWith("/workspaces")) {
        return makeJsonResponse({ workspaces: [WORKSPACE_FIXTURE] });
      }
      if (url.includes("/auth/ws-ticket")) {
        return makeJsonResponse({ ticket: "mock-ticket" });
      }
      return makeJsonResponse({});
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <QueryClientProvider client={sharedQueryClient}>
        <MemoryRouter initialEntries={[`/w/${WS_ID}/c/${CH_ID}`]}>
          <Routes>
            <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const canvasBtn = await screen.findByTestId("channel-canvas-button");
    expect(screen.getByText("Message feed stays mounted")).toBeInTheDocument();

    fireEvent.click(canvasBtn);

    const drawer = await screen.findByTestId("channel-canvas-drawer");
    expect(drawer).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText("Bob Builder")).toBeInTheDocument();
    });
    expect(screen.getByText("Message feed stays mounted")).toBeInTheDocument();
  });

  it("debounces auto-save (1.5s) after typing stops", async () => {
    vi.spyOn(canvasApi, "getChannelCanvas").mockResolvedValue({
      channelId: CH_ID,
      content: { format: "markdown-lite", text: "Initial notes" },
      version: 1,
      updatedBy: USER_1_ID,
      updatedAt: "2026-12-01T10:00:00.000Z",
    });

    const updateSpy = vi.spyOn(canvasApi, "updateChannelCanvas").mockResolvedValueOnce({
      channelId: CH_ID,
      content: { format: "markdown-lite", text: "Updated canvas notes" },
      version: 2,
      updatedBy: USER_1_ID,
      updatedAt: "2026-12-01T10:02:00.000Z",
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ChannelCanvasDrawer
          workspaceId={WS_ID}
          channel={CHANNEL_FIXTURE}
          myRole="member"
          currentUserId={USER_1_ID}
          members={MEMBERS_FIXTURE}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const textbox = await screen.findByRole("textbox", { name: "Channel canvas editor" });
    await waitFor(() => {
      expect(textbox.textContent).toContain("Initial notes");
    });

    vi.useFakeTimers();

    act(() => {
      textbox.innerHTML = "<p>Updated canvas notes</p>";
      fireEvent.input(textbox);
    });

    expect(updateSpy).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1550);
    });

    expect(updateSpy).toHaveBeenCalledWith(WS_ID, CH_ID, "Updated canvas notes", 1);
    expect(screen.getByTestId("canvas-save-status")).toHaveTextContent("Saved");
  });

  it("displays conflict reload banner on 409 VERSION_CONFLICT", async () => {
    const getSpy = vi.spyOn(canvasApi, "getChannelCanvas").mockResolvedValue({
      channelId: CH_ID,
      content: { format: "markdown-lite", text: "Initial notes" },
      version: 1,
      updatedBy: USER_1_ID,
      updatedAt: "2026-12-01T10:00:00.000Z",
    });

    vi.spyOn(canvasApi, "updateChannelCanvas").mockRejectedValueOnce(
      new ApiError("Canvas modified by another user", 409, "VERSION_CONFLICT"),
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ChannelCanvasDrawer
          workspaceId={WS_ID}
          channel={CHANNEL_FIXTURE}
          myRole="member"
          currentUserId={USER_1_ID}
          members={MEMBERS_FIXTURE}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const textbox = await screen.findByRole("textbox", { name: "Channel canvas editor" });
    await waitFor(() => {
      expect(textbox.textContent).toContain("Initial notes");
    });

    vi.useFakeTimers();

    act(() => {
      textbox.innerHTML = "<p>Stale conflicting edit</p>";
      fireEvent.input(textbox);
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1550);
    });

    expect(screen.getByTestId("canvas-conflict-reload")).toHaveTextContent(
      "Conflict detected — click to reload",
    );
    expect(getSpy).toHaveBeenCalledTimes(1);
  });

  it("toggles version history panel and restores a selected snapshot", async () => {
    vi.spyOn(canvasApi, "getChannelCanvas").mockResolvedValue({
      channelId: CH_ID,
      content: { format: "markdown-lite", text: "Current v2 content" },
      version: 2,
      updatedBy: USER_1_ID,
      updatedAt: "2026-12-01T10:05:00.000Z",
    });

    const historySpy = vi.spyOn(canvasApi, "getCanvasVersions").mockResolvedValue({
      items: [
        {
          id: "ver-2",
          version: 2,
          content: { format: "markdown-lite", text: "Current v2 content" },
          createdBy: USER_1_ID,
          createdAt: "2026-12-01T10:05:00.000Z",
        },
        {
          id: "ver-1",
          version: 1,
          content: { format: "markdown-lite", text: "Original v1 content" },
          createdBy: USER_2_ID,
          createdAt: "2026-12-01T09:30:00.000Z",
        },
      ],
      nextCursor: null,
    });

    const updateSpy = vi.spyOn(canvasApi, "updateChannelCanvas").mockResolvedValue({
      channelId: CH_ID,
      content: { format: "markdown-lite", text: "Original v1 content" },
      version: 3,
      updatedBy: USER_1_ID,
      updatedAt: "2026-12-01T10:10:00.000Z",
    });

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <ChannelCanvasDrawer
          workspaceId={WS_ID}
          channel={CHANNEL_FIXTURE}
          myRole="member"
          currentUserId={USER_1_ID}
          members={MEMBERS_FIXTURE}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole("textbox", { name: "Channel canvas editor" });

    fireEvent.click(screen.getByTestId("canvas-revisions-button"));

    await waitFor(() => {
      expect(historySpy).toHaveBeenCalledWith(WS_ID, CH_ID);
      expect(screen.getByTestId("canvas-revision-1")).toBeInTheDocument();
    });

    expect(screen.getByText("Original v1 content")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Restore this version/i }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith(WS_ID, CH_ID, "Original v1 content", 2);
      expect(screen.queryByTestId("canvas-revisions-panel")).not.toBeInTheDocument();
    });
  });
});
