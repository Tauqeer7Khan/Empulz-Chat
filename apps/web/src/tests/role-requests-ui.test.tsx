import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceSettingsView } from "../views/workspace-settings-view";
import { useAuthStore } from "../stores/auth";

describe("Phase 10.3 Role Requests Moderation UI Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-admin",
        email: "admin@example.com",
        displayName: "Admin User",
        avatarUrl: null,
      },
      accessToken: "admin-token",
    });
  });

  it("renders Role Requests tab for admins and approves/denies pending requests", async () => {
    let requests = [
      {
        id: "req-1",
        workspaceId: "ws-1",
        userId: "u-member",
        userDisplayName: "Alice Member",
        userEmail: "alice@example.com",
        roleId: "role-1",
        roleName: "Backend Team",
        roleColor: "#10b981",
        status: "pending",
        reason: "API maintenance",
        reviewedBy: null,
        reviewedAt: null,
        createdAt: new Date().toISOString(),
      },
    ];

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/workspaces")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            workspaces: [
              {
                id: "ws-1",
                slug: "acme",
                name: "Acme",
                role: "owner",
                createdAt: new Date().toISOString(),
              },
            ],
          }),
        };
      }
      if (url.endsWith("/members")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            members: [
              {
                id: "u-admin",
                displayName: "Admin User",
                avatarUrl: null,
                role: "owner",
                joinedAt: new Date().toISOString(),
              },
            ],
          }),
        };
      }
      if (url.endsWith("/roles")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            roles: [
              {
                id: "role-1",
                workspaceId: "ws-1",
                name: "Backend Team",
                color: "#10b981",
                isMentionable: true,
                createdAt: new Date().toISOString(),
              },
            ],
          }),
        };
      }
      if (url.includes("/role-requests/req-1/review") && init?.method === "POST") {
        const body = JSON.parse(init.body as string) as { action: "approve" | "reject" };
        const updated = {
          ...requests[0]!,
          status: body.action === "approve" ? "approved" : "rejected",
        };
        requests = [];
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ request: updated }),
        };
      }
      if (url.includes("/role-requests")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ items: requests, nextCursor: null }),
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({ channels: [], categories: [], invites: [], configured: false }),
      };
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/settings"]}>
          <Routes>
            <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const roleRequestsTab = await screen.findByRole("tab", { name: /role requests/i });
    fireEvent.click(roleRequestsTab);

    expect(await screen.findByText("Alice Member")).toBeInTheDocument();
    expect(screen.getByText("API maintenance")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /approve/i }));

    await waitFor(() => {
      expect(screen.getByText(/no pending role requests right now/i)).toBeInTheDocument();
    });
  });
});
