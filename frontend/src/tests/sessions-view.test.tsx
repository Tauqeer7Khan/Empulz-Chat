import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProfileView } from "../views/profile-view";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";

function renderProfileWithQuery() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ProfileView />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Active Sessions Management UI (Phase 1.3)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useUiStore.setState({ toast: null });
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-1",
        email: "alice@example.com",
        displayName: "Alice",
        avatarUrl: null,
        emailVerified: true,
      },
      accessToken: "jwt-token",
    });
  });

  it("renders session list, shows Current Session badge, and revokes a single other session", async () => {
    let sessions = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0",
        ipAddress: "127.0.0.1",
        createdAt: "2026-11-29T00:00:00.000Z",
        lastActiveAt: "2026-11-29T02:00:00.000Z",
        isCurrent: true,
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1",
        ipAddress: "10.0.0.12",
        createdAt: "2026-11-28T10:00:00.000Z",
        lastActiveAt: "2026-11-29T01:00:00.000Z",
        isCurrent: false,
      },
    ];

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/sessions") && (!init?.method || init.method === "GET")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ sessions }),
        };
      }
      if (
        url.endsWith("/auth/sessions/22222222-2222-4222-8222-222222222222") &&
        init?.method === "DELETE"
      ) {
        sessions = sessions.filter((s) => s.id !== "22222222-2222-4222-8222-222222222222");
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ ok: true, message: "Session revoked successfully" }),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    });

    renderProfileWithQuery();

    expect(await screen.findByText(/Chrome on macOS/i)).toBeInTheDocument();
    expect(screen.getByText(/Current Session/i)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /^show all \d+ sessions$/i }));
    expect(screen.getByText(/Safari on iOS/i)).toBeInTheDocument();

    // Only 1 Revoke button (current session must not have Revoke button)
    const revokeButtons = screen.getAllByRole("button", { name: /^Revoke/i });
    expect(revokeButtons).toHaveLength(1);

    fireEvent.click(revokeButtons[0]!);

    await waitFor(() => {
      expect(screen.queryByText(/Safari on iOS/i)).not.toBeInTheDocument();
    });

    expect(useUiStore.getState().toast?.message).toBe("Session revoked successfully");
  });

  it("confirms and revokes all other sessions while preserving the current session", async () => {
    let sessions = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        userAgent: "Chrome/125.0 Macintosh",
        ipAddress: "127.0.0.1",
        createdAt: "2026-11-29T00:00:00.000Z",
        lastActiveAt: "2026-11-29T02:00:00.000Z",
        isCurrent: true,
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        userAgent: "Firefox/126.0 Windows",
        ipAddress: "10.0.0.12",
        createdAt: "2026-11-28T10:00:00.000Z",
        lastActiveAt: "2026-11-29T01:00:00.000Z",
        isCurrent: false,
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        userAgent: "curl/8.7.1",
        ipAddress: "10.0.0.15",
        createdAt: "2026-11-28T11:00:00.000Z",
        lastActiveAt: "2026-11-29T01:30:00.000Z",
        isCurrent: false,
      },
    ];

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/sessions") && (!init?.method || init.method === "GET")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ sessions }),
        };
      }
      if (url.endsWith("/auth/sessions/other") && init?.method === "DELETE") {
        sessions = sessions.filter((s) => s.isCurrent);
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ ok: true, revokedCount: 2, message: "All other sessions revoked" }),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    });

    renderProfileWithQuery();

    const revokeAllBtn = await screen.findByRole("button", {
      name: /sign out of all other sessions/i,
    });
    fireEvent.click(revokeAllBtn);

    expect(
      screen.getByRole("alertdialog", { name: /confirm revoking all other sessions/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /confirm sign out/i }));

    await waitFor(() => {
      expect(screen.queryByText(/Firefox on Windows/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/curl\/8\.7\.1/i)).not.toBeInTheDocument();
    });

    expect(screen.getByText(/Chrome on macOS/i)).toBeInTheDocument();
    expect(useUiStore.getState().toast?.message).toBe("All other sessions revoked");
  });
});
