import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProfileView } from "../views/profile-view";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";

function renderProfileWithRoutes() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/profile"]}>
        <Routes>
          <Route path="/profile" element={<ProfileView />} />
          <Route path="/login" element={<div>Login Screen Redirected</div>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Phase 9 Account Lifecycle Web UI (Data Export & Account Deletion)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useUiStore.setState({ toast: null });
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-lifecycle-1",
        email: "alice@example.com",
        displayName: "Alice",
        avatarUrl: null,
        emailVerified: true,
      },
      accessToken: "jwt-lifecycle-token",
    });
  });

  it("renders Account Data Export card, requests export, and displays download link when ready", async () => {
    let exportStatus: "none" | "completed" = "none";

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/sessions")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ sessions: [] }),
        };
      }
      if (url.endsWith("/auth/export-data/status")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({
            job:
              exportStatus === "completed"
                ? {
                    id: "job-123",
                    status: "completed",
                    downloadUrl: "/api/v1/storage/files/export--u-lifecycle-1--job-123.json",
                    expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
                    createdAt: new Date().toISOString(),
                  }
                : null,
          }),
        };
      }
      if (url.endsWith("/auth/export-data") && init?.method === "POST") {
        exportStatus = "completed";
        return {
          ok: true,
          status: 202,
          headers: new Headers(),
          json: async () => ({
            job: {
              id: "job-123",
              status: "completed",
              downloadUrl: "/api/v1/storage/files/export--u-lifecycle-1--job-123.json",
              expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
              createdAt: new Date().toISOString(),
            },
          }),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    });

    renderProfileWithRoutes();

    expect(await screen.findByText(/no data export requested yet/i)).toBeInTheDocument();

    const requestBtn = screen.getByRole("button", { name: /request data export/i });
    fireEvent.click(requestBtn);

    const downloadLink = await screen.findByRole("link", { name: /download export archive/i });
    expect(downloadLink).toHaveAttribute(
      "href",
      "/api/v1/storage/files/export--u-lifecycle-1--job-123.json",
    );
    expect(screen.getByText(/ready for download/i)).toBeInTheDocument();
  });

  it("opens Danger Zone delete confirmation modal, validates password, handles errors, and logs out on success", async () => {
    let deletedPayload: { currentPassword?: string } | undefined;

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/sessions")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ sessions: [] }),
        };
      }
      if (url.endsWith("/auth/export-data/status")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ job: null }),
        };
      }
      if (url.endsWith("/auth/delete-account") && init?.method === "POST") {
        const body = JSON.parse(init.body as string) as { currentPassword?: string };
        if (body.currentPassword === "WrongPass!") {
          return {
            ok: false,
            status: 400,
            headers: new Headers({ "content-type": "application/json" }),
            json: async () => ({
              error: {
                code: "INVALID_CREDENTIALS",
                message: "Current password is incorrect",
              },
            }),
          };
        }
        deletedPayload = body;
        return {
          ok: true,
          status: 200,
          headers: new Headers({ "content-type": "application/json" }),
          json: async () => ({
            ok: true,
            message: "Your account has been permanently deleted and anonymized.",
          }),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    });

    renderProfileWithRoutes();

    fireEvent.click(screen.getByRole("button", { name: /^delete account$/i }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText(/confirm account deletion/i)).toBeInTheDocument();

    // Empty password check
    fireEvent.click(screen.getByRole("button", { name: /permanently delete account/i }));
    expect(await screen.findByText(/current password is required/i)).toBeInTheDocument();

    // Incorrect password keeps dialog open and shows server error
    const pwInput = screen.getByLabelText(/enter current password to confirm/i);
    fireEvent.change(pwInput, { target: { value: "WrongPass!" } });
    fireEvent.click(screen.getByRole("button", { name: /permanently delete account/i }));
    expect(await screen.findByText(/current password is incorrect/i)).toBeInTheDocument();
    expect(useAuthStore.getState().status).toBe("authed");

    // Valid password deletes account, clears auth store, and redirects to /login
    fireEvent.change(pwInput, { target: { value: "StrongPassword123!" } });
    fireEvent.click(screen.getByRole("button", { name: /permanently delete account/i }));

    await waitFor(() => {
      expect(screen.getByText("Login Screen Redirected")).toBeInTheDocument();
    });
    expect(deletedPayload).toEqual({ currentPassword: "StrongPassword123!" });
    expect(useAuthStore.getState().status).toBe("guest");
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();
  });
});
