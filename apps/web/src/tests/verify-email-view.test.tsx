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

describe("Phase 1.1 Email Verification Web UI Tests", () => {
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

  it("auto-confirms ?token=... on /verify-email mount and transitions authenticated user to verified", async () => {
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-1",
        email: "alice@example.com",
        displayName: "Alice Tester",
        avatarUrl: null,
        emailVerified: false,
      },
      accessToken: "mem-token",
    });

    const tokenValue = "a".repeat(64);
    const fetchMock = vi
      .fn()
      .mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/auth/verify-email/confirm") && init?.method === "POST") {
          return makeJsonResponse({ ok: true, message: "Email verified successfully" }, 200);
        }
        return makeJsonResponse({});
      });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/verify-email?token=${tokenValue}`]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Email verified")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Go to Chat" })).toHaveAttribute("href", "/");
    expect(useAuthStore.getState().user?.emailVerified).toBe(true);
    expect(screen.queryByTestId("unverified-email-banner")).not.toBeInTheDocument();
  });

  it("shows error state and allows requesting a new verification link on invalid token", async () => {
    const tokenValue = "bad".padEnd(64, "0");
    let requestBody: Record<string, unknown> | null = null;

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/auth/verify-email/confirm") && init?.method === "POST") {
          return makeJsonResponse(
            {
              error: {
                code: "INVALID_OR_EXPIRED_TOKEN",
                message: "Verification link is invalid or has expired",
                requestId: "req-1",
              },
            },
            400,
          );
        }
        if (url.endsWith("/auth/verify-email/request") && init?.method === "POST") {
          requestBody = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
          return makeJsonResponse({
            ok: true,
            message: "If the account exists, a verification link has been sent.",
          });
        }
        return makeJsonResponse({});
      }),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/verify-email?token=${tokenValue}`]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("Invalid or expired verification link")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Account email"), {
      target: { value: "bob@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Request new link" }));

    await waitFor(() => {
      expect(requestBody).toEqual({ email: "bob@example.com" });
      expect(
        screen.getByText("If the account exists, a verification link has been sent."),
      ).toBeInTheDocument();
    });
  });

  it("renders non-intrusive unverified email banner in authenticated layout and resends verification email", async () => {
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-2",
        email: "unverified@example.com",
        displayName: "Unverified User",
        avatarUrl: null,
        emailVerified: false,
      },
      accessToken: "mem-token",
    });

    let resentCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.endsWith("/auth/verify-email/request") && init?.method === "POST") {
          resentCount += 1;
          return makeJsonResponse({
            ok: true,
            message: "If the account exists, a verification link has been sent.",
          });
        }
        if (url === "/api/v1/workspaces") {
          return makeJsonResponse({ workspaces: [] });
        }
        return makeJsonResponse({});
      }),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/onboarding"]}>
          <AppRoutes />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const banner = await screen.findByTestId("unverified-email-banner");
    expect(banner).toHaveTextContent("Your email is unverified. Please check your inbox or");

    fireEvent.click(screen.getByRole("button", { name: "Resend Verification Email" }));

    await waitFor(() => {
      expect(resentCount).toBe(1);
      expect(
        screen.getByText("If the account exists, a verification link has been sent."),
      ).toBeInTheDocument();
    });
  });
});
