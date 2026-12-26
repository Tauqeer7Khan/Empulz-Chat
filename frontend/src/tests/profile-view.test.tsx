import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProfileView } from "../views/profile-view";
import { useAuthStore } from "../stores/auth";
import { useSkinStore } from "../stores/skin";

function renderProfile() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ProfileView />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ProfileView Component", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-profile-1",
        email: "profile@example.com",
        displayName: "Original Name",
        avatarUrl: null,
      },
      accessToken: "profile-token",
    });
  });

  it("renders email as read-only and displays current display name", () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ sessions: [] }),
    });

    renderProfile();

    const emailInput = screen.getByLabelText(/email address/i);
    expect(emailInput).toBeDisabled();
    expect(emailInput).toHaveValue("profile@example.com");

    const displayNameInput = screen.getByLabelText(/display name/i);
    expect(displayNameInput).toHaveValue("Original Name");
  });

  it("validates displayName and submits PATCH /me to update profile", async () => {
    let patchPayload: { displayName?: string } | undefined;
    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/sessions")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ sessions: [] }),
        };
      }
      if (url.includes("/api/v1/me") && init?.method === "PATCH") {
        patchPayload = JSON.parse(init.body as string) as { displayName?: string };
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            user: {
              id: "u-profile-1",
              email: "profile@example.com",
              displayName: patchPayload?.displayName ?? "Updated Name",
              avatarUrl: null,
            },
          }),
        };
      }
      return { ok: false, status: 404 };
    });

    renderProfile();

    const displayNameInput = screen.getByLabelText(/display name/i);
    const saveButton = screen.getByRole("button", { name: /save changes/i });

    // 1. Invalid display name (control character)
    fireEvent.change(displayNameInput, { target: { value: "Bad\u0000Name" } });
    fireEvent.click(saveButton);

    expect(await screen.findByText(/cannot contain control characters/i)).toBeInTheDocument();
    expect(patchPayload).toBeUndefined();

    // 2. Valid display name
    fireEvent.change(displayNameInput, { target: { value: "Updated Name" } });
    fireEvent.click(saveButton);

    await waitFor(() => {
      expect(screen.getByText(/profile updated successfully/i)).toBeInTheDocument();
    });

    expect(patchPayload).toEqual({ displayName: "Updated Name" });
    expect(useAuthStore.getState().user?.displayName).toBe("Updated Name");
  });

  it("switches appearance to Match system in Profile settings", () => {
    renderProfile();

    const radiogroup = screen.getByRole("radiogroup", { name: /appearance/i });
    const matchSystemRadio = radiogroup.querySelector(
      'button[role="radio"]:last-child',
    ) as HTMLButtonElement;
    expect(matchSystemRadio).toHaveTextContent("Match system");

    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    expect(localStorage.getItem("theme")).toBe("dark");

    fireEvent.click(screen.getByRole("radio", { name: "Match system" }));
    expect(localStorage.getItem("theme")).toBe("system");
    expect(screen.getByRole("radio", { name: "Match system" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });

  it("uploads a profile picture and shows it instead of the initials", async () => {
    const avatarUrl = "/api/v1/storage/files/avatars/u-profile-1?v=1";
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({ sessions: [], avatarUrl }),
    }));
    global.fetch = fetchMock as unknown as typeof fetch;
    renderProfile();
    expect(screen.getByText("ON")).toBeInTheDocument();

    const file = new File(["x"], "me.png", { type: "image/png" });
    fireEvent.change(screen.getByLabelText("Profile picture file"), { target: { files: [file] } });

    await waitFor(() => expect(useAuthStore.getState().user?.avatarUrl).toBe(avatarUrl));
    const call = fetchMock.mock.calls.find(([url]) => url.endsWith("/me/avatar"));
    expect(call?.[1]?.body).toBe(file);
    expect(screen.queryByText("ON")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove" })).toBeInTheDocument();
  });

  it("switches the site theme from its card in Appearance", () => {
    renderProfile();
    fireEvent.click(screen.getByRole("radio", { name: /new year theme/i }));
    expect(useSkinStore.getState().skin).toBe("newyear");
    fireEvent.click(screen.getByRole("radio", { name: /default theme/i }));
    expect(useSkinStore.getState().skin).toBe("default");
  });

  it("shows only the current session until all sessions are asked for", async () => {
    const at = "2026-12-26T09:00:00.000Z";
    const session = (id: string, isCurrent: boolean) => ({
      id,
      isCurrent,
      userAgent: null,
      ipAddress: null,
      createdAt: at,
      lastActiveAt: at,
      expiresAt: at,
    });
    global.fetch = vi.fn(async (url: string) =>
      url.endsWith("/auth/sessions")
        ? {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ sessions: [session("old", false), session("mine", true)] }),
          }
        : { ok: false, status: 404, headers: new Headers(), json: async () => ({}) },
    ) as unknown as typeof fetch;
    renderProfile();

    expect(await screen.findByTestId("session-item-mine")).toBeInTheDocument();
    expect(screen.queryByTestId("session-item-old")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show all 2 sessions" }));
    expect(screen.getByTestId("session-item-old")).toBeInTheDocument();
  });
});
