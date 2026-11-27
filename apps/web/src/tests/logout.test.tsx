import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router";
import { RootLayout } from "../routes";
import { useAuthStore } from "../stores/auth";
import { queryClient } from "../lib/query-client";

describe("Logout Flow", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-logout",
        email: "logout@example.com",
        displayName: "Logout User",
        avatarUrl: null,
      },
      accessToken: "token-to-logout",
    });
  });

  it("calls POST /auth/logout, clears auth store, clears React Query cache, and redirects to /login", async () => {
    // Populate a query in React Query cache to verify it gets cleared
    queryClient.setQueryData(["test-query"], { data: "cached-data" });
    expect(queryClient.getQueryData(["test-query"])).toBeDefined();

    let logoutCallMade = false;
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/api/v1/auth/logout")) {
        logoutCallMade = true;
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ status: "ok" }),
        };
      }
      return { ok: false, status: 404 };
    });

    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route element={<RootLayout />}>
            <Route path="/" element={<div>Chat Shell View</div>} />
          </Route>
          <Route path="/login" element={<div>Login Page After Logout</div>} />
        </Routes>
      </MemoryRouter>,
    );

    // Verify user initials and displayName are shown in header
    expect(screen.getByText("Logout User")).toBeInTheDocument();

    // Click Logout button
    const logoutBtn = screen.getByRole("button", { name: /log out/i });
    fireEvent.click(logoutBtn);

    // Verify POST /auth/logout was called
    await waitFor(() => {
      expect(logoutCallMade).toBe(true);
    });

    // Verify store was cleared to guest
    expect(useAuthStore.getState().status).toBe("guest");
    expect(useAuthStore.getState().accessToken).toBeNull();
    expect(useAuthStore.getState().user).toBeNull();

    // Verify React Query cache was cleared
    expect(queryClient.getQueryData(["test-query"])).toBeUndefined();

    // Verify navigated to /login
    expect(await screen.findByText("Login Page After Logout")).toBeInTheDocument();
  });
});
