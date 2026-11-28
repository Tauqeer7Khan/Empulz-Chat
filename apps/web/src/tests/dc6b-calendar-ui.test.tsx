import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceSettingsView } from "../views/workspace-settings-view";
import { WorkspaceShell } from "../views/workspace-shell";
import { queryClient } from "../lib/query-client";
import { workspaceKeys } from "../lib/workspace-api";
import { useAuthStore } from "../stores/auth";
import { handleRealtimeFrame, useRealtimeStore } from "../stores/realtime";
import { useUiStore } from "../stores/ui";

const USER_1 = {
  id: "u-1",
  email: "alice@example.com",
  displayName: "Alice Tester",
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

describe("DC-6b Google Calendar & Custom Status Web UI Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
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
    useRealtimeStore.setState({ status: "open", reconnectSeq: 0, presenceByWorkspace: {} });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("renders Google Calendar card states (disconnected, connect redirect, connected, disconnect, unconfigured) and strips ?google=connected", async () => {
    let gcalStatus = {
      configured: true,
      connected: false,
      accountEmail: null as string | null,
      scopes: [] as string[],
      connectedAt: null as string | null,
      expiresAt: null as string | null,
      autoStatusEnabled: true,
    };

    const assignMock = vi.fn();
    vi.stubGlobal("location", {
      ...window.location,
      assign: assignMock,
      href: "http://localhost:5173/w/ws-1/settings?google=connected",
      pathname: "/w/ws-1/settings",
      search: "?google=connected",
      hash: "",
    });
    const replaceStateSpy = vi.spyOn(window.history, "replaceState");

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === "/api/v1/workspaces") {
          return makeJsonResponse({
            workspaces: [{ id: "ws-1", name: "Acme", slug: "acme", role: "owner" }],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/members") {
          return makeJsonResponse({
            members: [
              {
                id: "u-1",
                displayName: "Alice Tester",
                avatarUrl: null,
                role: "owner",
                joinedAt: "2026-11-28T09:00:00.000Z",
              },
            ],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/presence") {
          return makeJsonResponse({ online: ["u-1"] });
        }
        if (url === "/api/v1/workspaces/ws-1/integrations/github/status") {
          return makeJsonResponse({
            configured: true,
            connected: false,
            externalUsername: null,
            scopes: null,
            connectedAt: null,
          });
        }
        if (url === "/api/v1/workspaces/ws-1/integrations/google/status") {
          return makeJsonResponse(gcalStatus);
        }
        if (
          url === "/api/v1/workspaces/ws-1/integrations/google/connect" &&
          init?.method === "POST"
        ) {
          return makeJsonResponse({
            authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth?client_id=g1&state=st1",
          });
        }
        if (url === "/api/v1/workspaces/ws-1/integrations/google" && init?.method === "DELETE") {
          gcalStatus = {
            ...gcalStatus,
            connected: false,
            accountEmail: null,
            scopes: [],
          };
          return makeJsonResponse({ disconnected: true });
        }
        return makeJsonResponse({}, 404);
      }),
    );

    // 1. Disconnected + ?google=connected cleaned via replaceState
    const view1 = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/settings?google=connected"]}>
          <Routes>
            <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/google calendar connected successfully/i)).toBeInTheDocument();
    expect(replaceStateSpy).toHaveBeenCalled();

    const gcalCard = await screen.findByTestId("integration-google-calendar");
    expect(within(gcalCard).getByText("Not connected")).toBeInTheDocument();
    expect(
      within(gcalCard).getByText(/automatically sets your status to 📅 'in a meeting'/i),
    ).toBeInTheDocument();

    fireEvent.click(within(gcalCard).getByRole("button", { name: /connect google calendar/i }));
    await waitFor(() => {
      expect(assignMock).toHaveBeenCalledWith(
        "https://accounts.google.com/o/oauth2/v2/auth?client_id=g1&state=st1",
      );
    });
    view1.unmount();

    // 2. Connected -> Disconnect transitions back to Not connected
    queryClient.clear();
    gcalStatus = {
      ...gcalStatus,
      connected: true,
      accountEmail: "alice@acme.test",
      scopes: ["https://www.googleapis.com/auth/calendar.freebusy"],
      connectedAt: "2026-11-28T10:00:00.000Z",
    };

    const view2 = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/settings"]}>
          <Routes>
            <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const gcalCard2 = await screen.findByTestId("integration-google-calendar");
    expect(await within(gcalCard2).findByText("Connected as alice@acme.test")).toBeInTheDocument();

    fireEvent.click(within(gcalCard2).getByRole("button", { name: /disconnect/i }));
    expect(await within(gcalCard2).findByText("Not connected")).toBeInTheDocument();
    view2.unmount();

    // 3. Unconfigured on server disables button
    queryClient.clear();
    gcalStatus = {
      ...gcalStatus,
      configured: false,
      connected: false,
      accountEmail: null,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/settings"]}>
          <Routes>
            <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const gcalCard3 = await screen.findByTestId("integration-google-calendar");
    expect(await within(gcalCard3).findByText("Not configured on server")).toBeInTheDocument();
    expect(
      within(gcalCard3).getByRole("button", { name: /connect google calendar/i }),
    ).toBeDisabled();
  });

  it("sets/clears custom status via modal, displays 📅 in message headers, and updates live on member.status_updated WS events", async () => {
    const membersPayload = [
      {
        id: "u-1",
        displayName: "Alice Tester",
        avatarUrl: null,
        role: "owner",
        joinedAt: "2026-11-28T09:00:00.000Z",
        customStatusText: null as string | null,
        customStatusEmoji: null as string | null,
        customStatusExpiresAt: null,
      },
      {
        id: "u-2",
        displayName: "Bob Martinez",
        avatarUrl: null,
        role: "admin",
        joinedAt: "2026-11-28T09:05:00.000Z",
        customStatusText: "In a meeting",
        customStatusEmoji: "📅",
        customStatusExpiresAt: null,
      },
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (url === "/api/v1/workspaces") {
          return makeJsonResponse({
            workspaces: [{ id: "ws-1", name: "Acme", slug: "acme", role: "owner" }],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/channels") {
          return makeJsonResponse({
            channels: [
              {
                id: "ch-1",
                workspaceId: "ws-1",
                type: "public",
                name: "general",
                topic: null,
                createdBy: "u-1",
                archivedAt: null,
                createdAt: "2026-11-28T09:00:00.000Z",
                isMember: true,
              },
            ],
          });
        }
        if (url === "/api/v1/workspaces/ws-1/presence") {
          return makeJsonResponse({ online: ["u-1", "u-2"] });
        }
        if (url === "/api/v1/workspaces/ws-1/members") {
          return makeJsonResponse({ members: membersPayload });
        }
        if (url === "/api/v1/workspaces/ws-1/members/me/status" && init?.method === "PATCH") {
          const parsed = JSON.parse(String(init.body)) as {
            customStatusText: string | null;
            customStatusEmoji: string | null;
          };
          return makeJsonResponse({
            status: {
              userId: "u-1",
              customStatusText: parsed.customStatusText,
              customStatusEmoji: parsed.customStatusEmoji,
              customStatusExpiresAt: null,
            },
          });
        }
        if (url.includes("/channels/ch-1/messages")) {
          return makeJsonResponse({
            messages: [
              {
                id: "01936b8e-7c00-7000-8000-000000000001",
                channelId: "ch-1",
                authorId: "u-2",
                author: { displayName: "Bob Martinez" },
                kind: "user",
                body: "Checking Q4 roadmap",
                createdAt: "2026-11-28T10:00:00.000Z",
                editedAt: null,
                deletedAt: null,
                reactions: [],
                mentions: [],
                unfurls: [],
              },
            ],
            hasMore: false,
          });
        }
        return makeJsonResponse({});
      }),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/c/ch-1"]}>
          <Routes>
            <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Message header renders Bob's 📅 custom status with tooltip "In a meeting"
    await screen.findByText("Checking Q4 roadmap");
    const statusBadge = await screen.findByTitle("In a meeting");
    expect(statusBadge).toHaveTextContent("📅");

    // Live WS member.status_updated updates Bob's status immediately in UI without reload
    handleRealtimeFrame({
      v: 1,
      type: "member.status_updated",
      workspaceId: "ws-1",
      data: {
        userId: "u-2",
        customStatusText: "Out for lunch",
        customStatusEmoji: "🥪",
        customStatusExpiresAt: null,
      },
    });

    const updatedBadge = await screen.findByTitle("Out for lunch");
    expect(updatedBadge).toHaveTextContent("🥪");

    // Open status modal from sidebar footer -> pick preset -> Save status
    fireEvent.click(screen.getByRole("button", { name: /set custom status/i }));
    fireEvent.click(await screen.findByRole("button", { name: /focusing/i }));
    fireEvent.click(screen.getByRole("button", { name: /save status/i }));

    await waitFor(() => {
      const members = queryClient.getQueryData<
        Array<{ id: string; customStatusText?: string | null }>
      >(workspaceKeys.members("ws-1"));
      expect(members?.find((m) => m.id === "u-1")?.customStatusText).toBe("Focusing");
    });

    expect(await screen.findByText("Focusing")).toBeInTheDocument();

    // Open modal again -> Clear status
    fireEvent.click(screen.getByRole("button", { name: /set custom status/i }));
    fireEvent.click(await screen.findByRole("button", { name: /clear status/i }));

    expect(await screen.findByText("Set a status")).toBeInTheDocument();
  });
});
