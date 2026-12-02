import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { useAuthStore } from "../stores/auth";
import { LoginDemoPanel } from "./LoginDemoPanel";

const STATUS_PAYLOAD = {
  enabled: true,
  roles: [
    { key: "owner", label: "CEO", description: "Workspace owner" },
    { key: "admin", label: "Admin", description: "Workspace administrator" },
    { key: "moderator", label: "Moderator", description: "Channel moderator" },
    { key: "member", label: "Member", description: "Workspace member" },
  ],
};

function renderWithRouter(initialEntry = "/login") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/login" element={<LoginDemoPanel />} />
        <Route path="/w/ws-demo" element={<div>Workspace Target</div>} />
        <Route path="/" element={<div>Home Target</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("LoginDemoPanel", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      status: "guest",
      user: null,
      accessToken: null,
    });
  });

  it("stays hidden when GET /api/v1/login-demo/status returns 404", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 404,
      headers: new Headers(),
      json: async () => ({ error: { code: "NOT_FOUND", message: "Not found" } }),
    });

    renderWithRouter();

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/v1/login-demo/status",
        expect.objectContaining({ method: "GET" }),
      );
    });
    expect(screen.queryByText(/or 1-click role demo/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sign in as/i })).not.toBeInTheDocument();
  });

  it("renders all 4 role buttons and concept project footer when enabled", async () => {
    global.fetch = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => STATUS_PAYLOAD,
    });

    renderWithRouter();

    expect(await screen.findByText(/or 1-click role demo/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign in as ceo/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign in as admin/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign in as moderator/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /sign in as member/i })).toBeInTheDocument();
    expect(
      screen.getByText("Concept project built by Tauqeer Khan for Empulz"),
    ).toBeInTheDocument();
  });

  it("submits selected role, shows busy disabled state, sets auth, and navigates using next param", async () => {
    let resolveLogin: (val: unknown) => void;
    const pendingLogin = new Promise((resolve) => {
      resolveLogin = resolve;
    });

    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => STATUS_PAYLOAD,
      })
      .mockReturnValueOnce(pendingLogin as Promise<Response>);

    renderWithRouter("/login?next=/w/ws-demo");

    const modBtn = await screen.findByRole("button", { name: /sign in as moderator/i });
    const ownerBtn = screen.getByRole("button", { name: /sign in as ceo/i });

    fireEvent.click(modBtn);

    expect(modBtn).toBeDisabled();
    expect(modBtn).toHaveAttribute("aria-busy", "true");
    expect(ownerBtn).toBeDisabled();

    expect(global.fetch).toHaveBeenLastCalledWith(
      "/api/v1/login-demo/login",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ role: "moderator" }),
      }),
    );

    resolveLogin!({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => ({
        accessToken: "demo-jwt-123",
        user: {
          id: "01936d00-0000-7000-8000-00000000000c",
          email: "moderator@empulz-demo.invalid",
          displayName: "Marcus Vance",
          avatarUrl: null,
          emailVerified: true,
        },
      }),
    });

    expect(await screen.findByText("Workspace Target")).toBeInTheDocument();
    expect(useAuthStore.getState().status).toBe("authed");
    expect(useAuthStore.getState().accessToken).toBe("demo-jwt-123");
    expect(useAuthStore.getState().user?.displayName).toBe("Marcus Vance");
  });

  it("shows seeded hint when API returns LOGIN_DEMO_NOT_SEEDED", async () => {
    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => STATUS_PAYLOAD,
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        headers: new Headers(),
        json: async () => ({
          error: {
            code: "LOGIN_DEMO_NOT_SEEDED",
            message: "Login Demo account is not seeded",
            requestId: "req-not-seeded",
          },
        }),
      });

    renderWithRouter();

    const adminBtn = await screen.findByRole("button", { name: /sign in as admin/i });
    fireEvent.click(adminBtn);

    expect(
      await screen.findByText("Login Demo is not seeded yet. Run pnpm login-demo:seed."),
    ).toBeInTheDocument();
  });

  it("shows rate-limit message when API returns 429", async () => {
    const headers429 = new Headers();
    headers429.set("retry-after", "30");

    global.fetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => STATUS_PAYLOAD,
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: headers429,
        json: async () => ({
          error: {
            code: "TOO_MANY_REQUESTS",
            message: "Rate limit exceeded",
            requestId: "req-429",
          },
        }),
      });

    renderWithRouter();

    const ownerBtn = await screen.findByRole("button", { name: /sign in as ceo/i });
    fireEvent.click(ownerBtn);

    expect(await screen.findByText("Too many attempts, try again shortly.")).toBeInTheDocument();
  });
});
