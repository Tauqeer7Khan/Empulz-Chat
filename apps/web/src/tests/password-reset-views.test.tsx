import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
import { AppRoutes } from "../routes";
import { queryClient } from "../lib/query-client";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

describe("Phase 1.2 Forgot Password & Reset Password Web UI Tests", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    useAuthStore.setState({
      status: "guest",
      user: null,
      accessToken: null,
    });
    useUiStore.setState({
      sidebarOpen: true,
      drawerOpen: false,
      toast: null,
      pendingInviteToken: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("links from /login to /forgot-password, submits email, and shows enumeration-safe confirmation", async () => {
    let submittedBody: Record<string, unknown> | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/auth/forgot-password") && init?.method === "POST") {
          submittedBody = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
          return makeJsonResponse({
            ok: true,
            message: "If an account exists with that email, a password reset link has been sent.",
          });
        }
        return makeJsonResponse({});
      }),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/login"]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const forgotLink = screen.getByRole("link", { name: "Forgot password?" });
    expect(forgotLink).toHaveAttribute("href", "/forgot-password");
    fireEvent.click(forgotLink);

    expect(await screen.findByText("Reset your password")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Email Address"), {
      target: { value: "  alice@example.com " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send Reset Link" }));

    await waitFor(() => {
      expect(submittedBody).toEqual({ email: "alice@example.com" });
      expect(
        screen.getByText("If an account exists for that email, we've sent reset instructions."),
      ).toBeInTheDocument();
    });
    expect(screen.getByRole("link", { name: "Return to sign in" })).toHaveAttribute(
      "href",
      "/login",
    );
  });

  it("validates missing token, enforces password matching, and submits reset-password form", async () => {
    let resetPayload: Record<string, unknown> | null = null;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/auth/reset-password") && init?.method === "POST") {
          resetPayload = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
          return makeJsonResponse({
            ok: true,
            message: "Password reset successfully. Please log in with your new password.",
          });
        }
        return makeJsonResponse({});
      }),
    );

    // 1. Missing token state
    const missingRender = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/reset-password"]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByText(/missing a valid token/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Request Password Reset" })).toHaveAttribute(
      "href",
      "/forgot-password",
    );
    missingRender.unmount();

    // 2. Valid token + mismatch validation -> fix -> submit
    const token = "t".repeat(64);
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/reset-password?token=${token}`]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const newPwInput = screen.getByLabelText("New Password");
    const confirmPwInput = screen.getByLabelText("Confirm New Password");

    fireEvent.change(newPwInput, { target: { value: "ValidPassword123!" } });
    fireEvent.change(confirmPwInput, { target: { value: "DifferentPassword123!" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset Password" }));

    expect(await screen.findByText("Passwords do not match")).toBeInTheDocument();
    expect(resetPayload).toBeNull();

    fireEvent.change(confirmPwInput, { target: { value: "ValidPassword123!" } });
    fireEvent.click(screen.getByRole("button", { name: "Reset Password" }));

    await waitFor(() => {
      expect(resetPayload).toEqual({
        token,
        newPassword: "ValidPassword123!",
      });
      expect(screen.getByText("Password updated")).toBeInTheDocument();
    });
    expect(screen.getByRole("link", { name: "Sign In" })).toHaveAttribute("href", "/login");
  });
});
