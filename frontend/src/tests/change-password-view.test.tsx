import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProfileView } from "../views/profile-view";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";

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

describe("Change Password UI (Phase 1.4)", () => {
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

  it("validates confirmation mismatch and submits POST /auth/change-password", async () => {
    let submittedPayload:
      { currentPassword?: string; newPassword?: string; revokeOtherSessions?: boolean } | undefined;

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/auth/sessions")) {
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ sessions: [] }),
        };
      }
      if (url.endsWith("/auth/change-password") && init?.method === "POST") {
        submittedPayload = JSON.parse(init.body as string);
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ ok: true, message: "Password updated successfully" }),
        };
      }
      return { ok: false, status: 404, headers: new Headers() };
    });

    renderProfile();

    expect(screen.queryByLabelText(/current password/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change password" }));
    const currentInput = screen.getByLabelText(/current password/i);
    const newInput = screen.getByLabelText(/^new password$/i);
    const confirmInput = screen.getByLabelText(/confirm new password/i);
    const submitBtn = screen.getByRole("button", { name: /update password/i });

    // Mismatch check
    fireEvent.change(currentInput, { target: { value: "OldPassword123!" } });
    fireEvent.change(newInput, { target: { value: "NewPassword123!" } });
    fireEvent.change(confirmInput, { target: { value: "Different123!" } });
    fireEvent.click(submitBtn);

    expect(await screen.findByText(/passwords do not match/i)).toBeInTheDocument();
    expect(submittedPayload).toBeUndefined();

    // Valid submit
    fireEvent.change(confirmInput, { target: { value: "NewPassword123!" } });
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(screen.getByText(/password updated successfully/i)).toBeInTheDocument();
    });

    expect(submittedPayload).toEqual({
      currentPassword: "OldPassword123!",
      newPassword: "NewPassword123!",
      revokeOtherSessions: true,
    });
    expect(useUiStore.getState().toast?.message).toBe("Password updated successfully");
  });
});
