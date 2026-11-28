import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AcceptInviteView } from "../views/accept-invite-view";
import { WorkspaceSettingsView } from "../views/workspace-settings-view";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";

const TOKEN = "a".repeat(64);
const WS_ID = "11111111-1111-4111-8111-111111111111";

function renderAcceptInvite(initialEntry = `/invite/${TOKEN}`) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="/invite/:token" element={<AcceptInviteView />} />
          <Route path="/w/:workspaceId" element={<div>Workspace Home</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Phase 2.1 Workspace Email Invites Web UI Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useUiStore.setState({ toast: null });
  });

  it("shows sign-in and create-account prompts on /invite/:token for unauthenticated visitors", async () => {
    useAuthStore.setState({ status: "guest", user: null, accessToken: null });

    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        workspace: { id: WS_ID, name: "Acme Labs", slug: "acme-labs" },
        inviter: { displayName: "Alice" },
        role: "admin",
        email: "bob@acme.test",
      }),
    });

    renderAcceptInvite();

    expect(await screen.findByText(/Join Acme Labs as admin/i)).toBeInTheDocument();
    expect(screen.getByText(/bob@acme\.test/i)).toBeInTheDocument();

    const signInLink = screen.getByRole("link", { name: /sign in to accept/i });
    const createLink = screen.getByRole("link", { name: /create account to accept/i });
    expect(signInLink).toHaveAttribute(
      "href",
      `/login?next=${encodeURIComponent(`/invite/${TOKEN}`)}`,
    );
    expect(createLink).toHaveAttribute(
      "href",
      `/signup?next=${encodeURIComponent(`/invite/${TOKEN}`)}`,
    );
  });

  it("accepts invite for authenticated user and redirects to /w/:workspaceId", async () => {
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-bob",
        email: "bob@acme.test",
        displayName: "Bob",
        avatarUrl: null,
        emailVerified: true,
      },
      accessToken: "jwt-bob",
    });

    let accepted = false;
    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith(`/invites/${TOKEN}`) && (!init?.method || init.method === "GET")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            workspace: { id: WS_ID, name: "Acme Labs", slug: "acme-labs" },
            inviter: { displayName: "Alice" },
            role: "member",
            email: "bob@acme.test",
          }),
        };
      }
      if (url.endsWith(`/invites/${TOKEN}/accept`) && init?.method === "POST") {
        accepted = true;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ ok: true, workspaceId: WS_ID, workspaceSlug: "acme-labs" }),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    });

    renderAcceptInvite();

    const acceptBtn = await screen.findByTestId("accept-invite-btn");
    fireEvent.click(acceptBtn);

    expect(await screen.findByText("Workspace Home")).toBeInTheDocument();
    expect(accepted).toBe(true);
    expect(useUiStore.getState().toast?.message).toBe("Joined Acme Labs");
  });

  it("submits Invite by Email form in Workspace Settings Invites tab", async () => {
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-owner",
        email: "owner@acme.test",
        displayName: "Owner",
        avatarUrl: null,
        emailVerified: true,
      },
      accessToken: "jwt-owner",
    });

    let sentPayload: { email?: string; role?: string } | undefined;
    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/workspaces")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            workspaces: [
              { id: WS_ID, slug: "acme", name: "Acme", role: "owner", createdAt: "2026-11-01" },
            ],
          }),
        };
      }
      if (
        url.endsWith(`/workspaces/${WS_ID}/members`) ||
        url.endsWith(`/workspaces/${WS_ID}/channels`)
      ) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => (url.endsWith("/members") ? { members: [] } : { channels: [] }),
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
      if (url.endsWith(`/workspaces/${WS_ID}/invites`) && init?.method === "POST") {
        sentPayload = JSON.parse(init.body as string);
        return {
          ok: true,
          status: 201,
          headers: new Headers(),
          json: async () => ({
            ok: true,
            invite: {
              id: "inv-1",
              email: sentPayload?.email,
              role: sentPayload?.role,
              expiresAt: "2026-12-06T00:00:00.000Z",
            },
          }),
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
      return { ok: false, status: 404, headers: new Headers() };
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/w/${WS_ID}/settings`]}>
          <Routes>
            <Route path="/w/:workspaceId/settings" element={<WorkspaceSettingsView />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const invitesTab = await screen.findByRole("tab", { name: /invites/i });
    fireEvent.click(invitesTab);

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: "teammate@acme.test" },
    });
    fireEvent.change(screen.getByLabelText(/^role$/i), {
      target: { value: "admin" },
    });
    fireEvent.click(screen.getByRole("button", { name: /send invite/i }));

    await waitFor(() => {
      expect(sentPayload).toEqual({ email: "teammate@acme.test", role: "admin" });
    });
    expect(useUiStore.getState().toast?.message).toBe("Invitation email sent");
  });
});
