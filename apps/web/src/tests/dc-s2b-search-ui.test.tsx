import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceShell } from "../views/workspace-shell";
import { queryClient } from "../lib/query-client";
import { useAuthStore } from "../stores/auth";
import { useRealtimeStore } from "../stores/realtime";
import { useUiStore } from "../stores/ui";

const USER_ALICE = {
  id: "u-1",
  email: "alice@acme.test",
  displayName: "Alice Chen",
  avatarUrl: null,
};

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{loc.pathname}</div>;
}

describe("DC-S2b Full-Text Message Search UI Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    useAuthStore.setState({
      status: "authed",
      user: USER_ALICE,
      accessToken: "mem-token",
    });
    useUiStore.setState({
      sidebarOpen: true,
      drawerOpen: false,
      searchOpen: false,
      toast: null,
      pendingInviteToken: null,
    });
    useRealtimeStore.setState({
      status: "open",
      reconnectSeq: 0,
      presenceByWorkspace: { "ws-1": { "u-2": true } },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function setupWorkspaceFetchMock() {
    const searchCalls: string[] = [];

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/v1/workspaces") {
        return makeJsonResponse({
          workspaces: [{ id: "ws-1", name: "Acme Labs", slug: "acme-labs", role: "owner" }],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/channels") {
        return makeJsonResponse({
          channels: [
            {
              id: "ch-gen",
              workspaceId: "ws-1",
              type: "public",
              name: "general",
              topic: "Announcements",
              createdBy: "u-1",
              archivedAt: null,
              createdAt: "2026-11-28T09:00:00.000Z",
              isMember: true,
              hasUnread: false,
              mentionCount: 0,
            },
            {
              id: "ch-eng",
              workspaceId: "ws-1",
              type: "public",
              name: "engineering",
              topic: "Architecture",
              createdBy: "u-1",
              archivedAt: null,
              createdAt: "2026-11-28T09:05:00.000Z",
              isMember: true,
              hasUnread: false,
              mentionCount: 0,
            },
            {
              id: "ch-unjoined",
              workspaceId: "ws-1",
              type: "public",
              name: "watercooler",
              topic: null,
              createdBy: "u-2",
              archivedAt: null,
              createdAt: "2026-11-28T09:10:00.000Z",
              isMember: false,
              hasUnread: false,
              mentionCount: 0,
            },
          ],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/members") {
        return makeJsonResponse({
          members: [
            {
              id: "u-1",
              displayName: "Alice Chen",
              avatarUrl: null,
              role: "owner",
              joinedAt: "2026-11-28T09:00:00.000Z",
            },
            {
              id: "u-2",
              displayName: "Bob Martinez",
              avatarUrl: null,
              role: "admin",
              joinedAt: "2026-11-28T09:05:00.000Z",
            },
          ],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/presence") {
        return makeJsonResponse({ online: ["u-2"] });
      }
      if (url.startsWith("/api/v1/workspaces/ws-1/messages/search")) {
        searchCalls.push(url);
        const sp = new URL(url, "http://localhost").searchParams;
        const q = sp.get("q");
        const channelId = sp.get("channelId");
        const authorId = sp.get("authorId");
        const before = sp.get("before");

        if (q === "nonexistent") {
          return makeJsonResponse({ data: { items: [], nextCursor: null } });
        }

        if (q === "c++ [prod]") {
          return makeJsonResponse({
            data: {
              items: [
                {
                  id: "msg-regex",
                  channelId: "ch-eng",
                  channelName: "engineering",
                  channelType: "public",
                  author: { id: "u-2", displayName: "Bob Martinez", avatarUrl: null },
                  body: "Built c++ [prod] binary cleanly <script>alert(1)</script>",
                  createdAt: "2026-11-28T11:00:00.000Z",
                  editedAt: null,
                },
              ],
              nextCursor: null,
            },
          });
        }

        if (channelId === "ch-eng" && authorId === "u-2") {
          return makeJsonResponse({
            data: {
              items: [
                {
                  id: "msg-filtered",
                  channelId: "ch-eng",
                  channelName: "engineering",
                  channelType: "public",
                  author: { id: "u-2", displayName: "Bob Martinez", avatarUrl: null },
                  body: "Filtered deploy pipeline update in engineering",
                  createdAt: "2026-11-28T10:45:00.000Z",
                  editedAt: null,
                },
              ],
              nextCursor: null,
            },
          });
        }

        if (before === "msg-1") {
          return makeJsonResponse({
            data: {
              items: [
                {
                  id: "msg-0",
                  channelId: "ch-eng",
                  channelName: "engineering",
                  channelType: "public",
                  author: { id: "u-2", displayName: "Bob Martinez", avatarUrl: null },
                  body: "Older engineering deploy checklist",
                  createdAt: "2026-11-28T09:30:00.000Z",
                  editedAt: null,
                },
              ],
              nextCursor: null,
            },
          });
        }

        return makeJsonResponse({
          data: {
            items: [
              {
                id: "msg-1",
                channelId: "ch-gen",
                channelName: "general",
                channelType: "public",
                author: { id: "u-1", displayName: "Alice Chen", avatarUrl: null },
                body: "First deploy rollout notice",
                createdAt: "2026-11-28T10:00:00.000Z",
                editedAt: null,
              },
            ],
            nextCursor: "msg-1",
          },
        });
      }
      if (url.includes("/messages")) {
        return makeJsonResponse({ messages: [], hasMore: false });
      }
      return makeJsonResponse({}, 404);
    });

    vi.stubGlobal("fetch", fetchMock);
    return { searchCalls };
  }

  it("opens via header Search button & Ctrl+Shift+F, debounces search, renders safe <mark> highlights, and filters by channel/author", async () => {
    const { searchCalls } = setupWorkspaceFetchMock();

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/c/ch-gen"]}>
          <Routes>
            <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const openBtn = await screen.findByTestId("open-search-button");
    fireEvent.click(openBtn);

    const searchInput = await screen.findByTestId("message-search-input");
    expect(searchInput).toBeInTheDocument();

    // Channel filter excludes unjoined #watercooler
    const channelSelect = screen.getByTestId("search-channel-filter");
    expect(channelSelect).toHaveTextContent("#general");
    expect(channelSelect).toHaveTextContent("#engineering");
    expect(channelSelect).not.toHaveTextContent("watercooler");

    // Debounced search triggers after 250ms
    fireEvent.change(searchInput, { target: { value: "c++ [prod]" } });
    expect(searchCalls).toHaveLength(0);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });

    const resultRow = await screen.findByTestId("search-result-msg-regex");
    const marks = resultRow.querySelectorAll("mark");
    expect(marks.length).toBeGreaterThanOrEqual(2);
    expect(Array.from(marks).map((m) => m.textContent)).toEqual(["c++", "[prod]"]);
    // Safe rendering: script tags remain escaped plain text, zero executable <script> element
    expect(resultRow.querySelector("script")).toBeNull();
    expect(resultRow).toHaveTextContent("<script>alert(1)</script>");

    // Apply channel + author filters + Enter immediate search
    fireEvent.change(searchInput, { target: { value: "deploy" } });
    fireEvent.change(channelSelect, { target: { value: "ch-eng" } });
    fireEvent.change(screen.getByTestId("search-author-filter"), { target: { value: "u-2" } });

    const filteredRow = await screen.findByTestId("search-result-msg-filtered");
    expect(filteredRow).toHaveTextContent("Filtered");
    expect(
      searchCalls.some((u) => u.includes("channelId=ch-eng") && u.includes("authorId=u-2")),
    ).toBe(true);

    // Toggle close via Ctrl+Shift+F
    fireEvent.keyDown(window, { key: "F", ctrlKey: true, shiftKey: true });
    await waitFor(() => {
      expect(screen.queryByTestId("message-search-input")).not.toBeInTheDocument();
    });
  });

  it("handles empty state, Load more results pagination via nextCursor, and navigates on click", async () => {
    const { searchCalls } = setupWorkspaceFetchMock();

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/c/ch-gen"]}>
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

    await screen.findByTestId("open-search-button");

    // Open with Cmd+Shift+F
    fireEvent.keyDown(window, { key: "f", metaKey: true, shiftKey: true });
    const searchInput = await screen.findByTestId("message-search-input");

    // Empty state via Enter
    fireEvent.change(searchInput, { target: { value: "nonexistent" } });
    fireEvent.keyDown(searchInput, { key: "Enter" });
    expect(await screen.findByText(/No messages found matching/i)).toBeInTheDocument();

    // Load page 1 then "Load more results" via nextCursor
    fireEvent.change(searchInput, { target: { value: "deploy" } });
    fireEvent.keyDown(searchInput, { key: "Enter" });

    expect(await screen.findByTestId("search-result-msg-1")).toBeInTheDocument();
    const loadMoreBtn = await screen.findByRole("button", { name: /load more results/i });
    fireEvent.click(loadMoreBtn);

    const secondPageRow = await screen.findByTestId("search-result-msg-0");
    expect(secondPageRow).toHaveTextContent("Older engineering");
    expect(searchCalls.some((u) => u.includes("before=msg-1"))).toBe(true);

    // Clicking result navigates to /w/ws-1/c/ch-eng and closes modal
    fireEvent.click(secondPageRow);
    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent("/w/ws-1/c/ch-eng");
      expect(screen.queryByTestId("message-search-input")).not.toBeInTheDocument();
    });
  });
});
