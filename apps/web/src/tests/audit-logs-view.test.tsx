import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WorkspaceSettingsView } from "../views/workspace-settings-view";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";

const WS_ID = "11111111-1111-4111-8111-111111111111";

function renderWorkspaceSettings() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[`/w/${WS_ID}/settings`]}>
        <Routes>
          <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Workspace Audit Logs Viewer UI (Phase 1.4)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useUiStore.setState({ toast: null });
  });

  it("hides Audit Logs tab for regular members and shows filtered/paginated table for Admins", async () => {
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-member",
        email: "member@example.com",
        displayName: "Member",
        avatarUrl: null,
        emailVerified: true,
      },
      accessToken: "tok",
    });

    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith("/workspaces")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            workspaces: [
              { id: WS_ID, slug: "acme", name: "Acme", role: "member", createdAt: "2026-11-01" },
            ],
          }),
        };
      }
      if (url.endsWith(`/workspaces/${WS_ID}/members`)) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ members: [] }),
        };
      }
      if (url.endsWith(`/workspaces/${WS_ID}/channels`)) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ channels: [] }),
        };
      }
      if (url.endsWith(`/workspaces/${WS_ID}/presence`)) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ online: [] }),
        };
      }
      if (
        url.includes("/integrations/github/status") ||
        url.includes("/integrations/google/status")
      ) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ configured: false, connected: false }),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    });

    const { unmount } = renderWorkspaceSettings();
    await screen.findByText(/Acme Settings/i);
    expect(screen.queryByRole("tab", { name: /audit logs/i })).not.toBeInTheDocument();
    unmount();

    // Now render as Admin
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-admin",
        email: "admin@example.com",
        displayName: "Admin User",
        avatarUrl: null,
        emailVerified: true,
      },
      accessToken: "admin-tok",
    });

    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith("/workspaces")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            workspaces: [
              { id: WS_ID, slug: "acme", name: "Acme", role: "admin", createdAt: "2026-11-01" },
            ],
          }),
        };
      }
      if (url.endsWith(`/workspaces/${WS_ID}/members`)) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ members: [] }),
        };
      }
      if (url.endsWith(`/workspaces/${WS_ID}/invites`)) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ invites: [] }),
        };
      }
      if (url.endsWith(`/workspaces/${WS_ID}/channels`)) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ channels: [] }),
        };
      }
      if (url.endsWith(`/workspaces/${WS_ID}/presence`)) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ online: [] }),
        };
      }
      if (
        url.includes("/integrations/github/status") ||
        url.includes("/integrations/google/status")
      ) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ configured: false, connected: false }),
        };
      }
      if (url.includes(`/workspaces/${WS_ID}/audit-logs`)) {
        const parsedUrl = new URL(url, "http://localhost");
        const action = parsedUrl.searchParams.get("action");
        const before = parsedUrl.searchParams.get("before");

        if (action === "channel.created") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              auditLogs: [
                {
                  id: "0194b1a0-0000-7000-8000-000000000003",
                  action: "channel.created",
                  actorId: "u-admin",
                  actorName: "Admin User",
                  actorEmail: "admin@example.com",
                  actorAvatarUrl: null,
                  resourceType: null,
                  resourceId: null,
                  metadata: { name: "security" },
                  ipAddress: "127.0.0.1",
                  createdAt: "2026-11-29T01:00:00.000Z",
                },
              ],
              nextCursor: null,
            }),
          };
        }

        if (before === "cursor-1") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({
              auditLogs: [
                {
                  id: "0194b1a0-0000-7000-8000-000000000002",
                  action: "workspace.created",
                  actorId: "u-admin",
                  actorName: "Admin User",
                  actorEmail: "admin@example.com",
                  actorAvatarUrl: null,
                  resourceType: null,
                  resourceId: null,
                  metadata: { name: "Acme" },
                  ipAddress: "127.0.0.1",
                  createdAt: "2026-11-29T00:00:00.000Z",
                },
              ],
              nextCursor: null,
            }),
          };
        }

        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            auditLogs: [
              {
                id: "0194b1a0-0000-7000-8000-000000000001",
                action: "invite.created",
                actorId: "u-admin",
                actorName: "Admin User",
                actorEmail: "admin@example.com",
                actorAvatarUrl: null,
                resourceType: null,
                resourceId: null,
                metadata: { maxUses: 5 },
                ipAddress: "127.0.0.1",
                createdAt: "2026-11-29T02:00:00.000Z",
              },
            ],
            nextCursor: "cursor-1",
          }),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    });

    renderWorkspaceSettings();
    const auditTab = await screen.findByRole("tab", { name: /audit logs/i });
    fireEvent.click(auditTab);

    const table = await screen.findByTestId("audit-logs-table");
    expect(table).toHaveTextContent("invite.created");
    expect(table).toHaveTextContent("Admin User");

    // Load More pagination
    fireEvent.click(screen.getByRole("button", { name: /load more/i }));
    await waitFor(() => {
      expect(screen.getByTestId("audit-logs-table")).toHaveTextContent("workspace.created");
    });

    // Filter by action
    fireEvent.change(screen.getByTestId("audit-action-filter"), {
      target: { value: "channel.created" },
    });

    await waitFor(() => {
      const updatedTable = screen.getByTestId("audit-logs-table");
      expect(updatedTable).toHaveTextContent("channel.created");
      expect(updatedTable).not.toHaveTextContent("invite.created");
    });
  });
});
