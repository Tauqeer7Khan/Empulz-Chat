import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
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

describe("DC-S1 Cmd+K / Ctrl+K Quick Switcher UI Tests", () => {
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
      toast: null,
      pendingInviteToken: null,
    });
    useRealtimeStore.setState({
      status: "open",
      reconnectSeq: 0,
      presenceByWorkspace: { "ws-1": { "u-2": true, "u-3": false } },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function setupWorkspaceFetchMock() {
    const joinedEndpoints: string[] = [];
    const dmPayloads: Array<{ userId: string }> = [];

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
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
              topic: "Company announcements",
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
              topic: "Architecture and deploys",
              createdBy: "u-1",
              archivedAt: null,
              createdAt: "2026-11-28T09:05:00.000Z",
              isMember: true,
              hasUnread: true,
              mentionCount: 2,
            },
            {
              id: "ch-rand",
              workspaceId: "ws-1",
              type: "public",
              name: "random",
              topic: "Watercooler chatter",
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
              customStatusEmoji: "📅",
              customStatusText: "In a meeting",
            },
            {
              id: "u-3",
              displayName: "Charlie Kim",
              avatarUrl: null,
              role: "member",
              joinedAt: "2026-11-28T09:10:00.000Z",
            },
          ],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/presence") {
        return makeJsonResponse({ online: ["u-2"] });
      }
      if (url === "/api/v1/workspaces/ws-1/channels/ch-rand/join" && init?.method === "POST") {
        joinedEndpoints.push(url);
        return makeJsonResponse({ status: "joined" });
      }
      if (url === "/api/v1/workspaces/ws-1/dms" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { userId: string };
        dmPayloads.push(body);
        return makeJsonResponse({
          channel: {
            id: `dm-${body.userId}`,
            workspaceId: "ws-1",
            type: "dm",
            dmHash: "hash-dm",
            createdAt: "2026-11-28T10:00:00.000Z",
            isMember: true,
            otherUser: { id: body.userId, displayName: "Bob Martinez" },
          },
        });
      }
      if (url.includes("/messages")) {
        return makeJsonResponse({ messages: [], hasMore: false });
      }
      return makeJsonResponse({}, 404);
    });

    vi.stubGlobal("fetch", fetchMock);
    return { joinedEndpoints, dmPayloads };
  }

  it("opens via Ctrl+K / Cmd+K and sidebar trigger, filters items, and navigates with ArrowDown + Enter", async () => {
    setupWorkspaceFetchMock();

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

    await screen.findByTestId("quick-switcher-trigger");

    // 1. Open via Ctrl+K
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const searchInput = await screen.findByPlaceholderText("Jump to a channel, DM, or member...");
    expect(searchInput).toBeInTheDocument();

    // Close via Escape / Ctrl+K toggle
    fireEvent.keyDown(window, { key: "K", metaKey: true });
    await waitFor(() => {
      expect(
        screen.queryByPlaceholderText("Jump to a channel, DM, or member..."),
      ).not.toBeInTheDocument();
    });

    // 2. Open via sidebar trigger button
    fireEvent.click(screen.getByTestId("quick-switcher-trigger"));
    const input2 = await screen.findByPlaceholderText("Jump to a channel, DM, or member...");

    // Shows joined channels, unjoined public channels ("Join" badge), and members (excluding current user)
    expect(screen.getByText("Browse Public Channels")).toBeInTheDocument();
    expect(screen.getByText("Direct Messages & Members")).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /alice chen/i })).not.toBeInTheDocument();
    expect(screen.getByRole("option", { name: /bob martinez/i })).toBeInTheDocument();

    // 3. Filter and ArrowDown + Enter to jump to #engineering
    fireEvent.change(input2, { target: { value: "e" } });
    // First match with "e" is #general, second is #engineering -> ArrowDown moves to #engineering
    fireEvent.keyDown(input2, { key: "ArrowDown" });
    fireEvent.keyDown(input2, { key: "Enter" });

    await waitFor(() => {
      expect(screen.getByTestId("location-probe")).toHaveTextContent("/w/ws-1/c/ch-eng");
    });
  });

  it("joins an unjoined public channel on select and opens a DM when selecting a member", async () => {
    const { joinedEndpoints, dmPayloads } = setupWorkspaceFetchMock();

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

    // Join unjoined #random via Quick Switcher
    const trigger = await screen.findByTestId("quick-switcher-trigger");
    fireEvent.click(trigger);

    const input = await screen.findByPlaceholderText("Jump to a channel, DM, or member...");
    fireEvent.change(input, { target: { value: "random" } });

    const randomOption = await screen.findByRole("option", { name: /random/i });
    expect(randomOption).toHaveTextContent("Join");
    fireEvent.click(randomOption);

    await waitFor(() => {
      expect(joinedEndpoints).toContain("/api/v1/workspaces/ws-1/channels/ch-rand/join");
      expect(screen.getByTestId("location-probe")).toHaveTextContent("/w/ws-1/c/ch-rand");
    });

    // Open again and select Bob Martinez to open/create DM
    fireEvent.click(screen.getByTestId("quick-switcher-trigger"));
    const input2 = await screen.findByPlaceholderText("Jump to a channel, DM, or member...");
    fireEvent.change(input2, { target: { value: "bob" } });

    const bobOption = await screen.findByRole("option", { name: /bob martinez/i });
    expect(bobOption).toHaveTextContent("📅");
    expect(bobOption).toHaveTextContent("admin");
    fireEvent.click(bobOption);

    await waitFor(() => {
      expect(dmPayloads).toEqual([{ userId: "u-2" }]);
      expect(screen.getByTestId("location-probe")).toHaveTextContent("/w/ws-1/c/dm-u-2");
    });
  });
});
