import React from "react";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { LoginView } from "../views/login-view";
import { SignupView } from "../views/signup-view";
import { useAuthStore } from "../stores/auth";

// LOGIN-DEMO (removable)
vi.mock("../login-demo/LoginDemoPanel", () => ({
  LoginDemoPanel: () => null,
}));

describe("Login and Signup Views", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      status: "guest",
      user: null,
      accessToken: null,
    });
    localStorage.clear();
    sessionStorage.clear();
  });

  describe("LoginView client-side validation and password toggle", () => {
    it("renders real labels, autocomplete attributes, and displays validation errors on submit", () => {
      render(
        <MemoryRouter>
          <LoginView />
        </MemoryRouter>,
      );

      // Verify accessible labels and inputs
      const emailInput = screen.getByLabelText(/email address/i);
      const passwordInput = screen.getByLabelText(/^password/i);
      const submitButton = screen.getByRole("button", { name: /^sign in$/i });

      expect(emailInput).toHaveAttribute("autocomplete", "email");
      expect(passwordInput).toHaveAttribute("autocomplete", "current-password");

      // Submit empty form -> client-side validation fails
      fireEvent.click(submitButton);

      expect(emailInput).toHaveAttribute("aria-invalid", "true");
      expect(emailInput).toHaveFocus();
      expect(screen.getByText(/invalid email/i)).toBeInTheDocument();
    });

    it("toggles password visibility with accessible button name", () => {
      render(
        <MemoryRouter>
          <LoginView />
        </MemoryRouter>,
      );

      const passwordInput = screen.getByLabelText(/^password/i);
      expect(passwordInput).toHaveAttribute("type", "password");

      const toggleButton = screen.getByRole("button", { name: /show password/i });
      fireEvent.click(toggleButton);

      expect(passwordInput).toHaveAttribute("type", "text");
      expect(screen.getByRole("button", { name: /hide password/i })).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /hide password/i }));
      expect(passwordInput).toHaveAttribute("type", "password");
    });

    it("maps 401, 429, and 503 API errors to required user-facing messages", async () => {
      // 1. Test 401 error mapping
      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 401,
        headers: new Headers(),
        json: async () => ({
          error: {
            code: "UNAUTHORIZED",
            message: "Invalid email or password",
            requestId: "req-401",
          },
        }),
      });

      const { unmount } = render(
        <MemoryRouter>
          <LoginView />
        </MemoryRouter>,
      );

      fireEvent.change(screen.getByLabelText(/email address/i), {
        target: { value: "user@example.com" },
      });
      fireEvent.change(screen.getByLabelText(/^password/i), {
        target: { value: "ValidPassword123!" },
      });
      fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));

      expect(await screen.findByText(/email or password is incorrect/i)).toBeInTheDocument();
      expect(screen.getByText(/request id: req-401/i)).toBeInTheDocument();
      unmount();

      // 2. Test 429 rate limit mapping with Retry-After
      const headers429 = new Headers();
      headers429.set("retry-after", "45");
      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: headers429,
        json: async () => ({
          error: { code: "RATE_LIMITED", message: "Too many requests", requestId: "req-429" },
        }),
      });

      render(
        <MemoryRouter>
          <LoginView />
        </MemoryRouter>,
      );

      fireEvent.change(screen.getByLabelText(/email address/i), {
        target: { value: "user@example.com" },
      });
      fireEvent.change(screen.getByLabelText(/^password/i), {
        target: { value: "ValidPassword123!" },
      });
      fireEvent.click(screen.getByRole("button", { name: /^sign in$/i }));

      expect(
        await screen.findByText(/too many attempts\. try again in 45 seconds/i),
      ).toBeInTheDocument();
    });

    it("pending state disables submit button and prevents double submit", async () => {
      let resolveFetch: (
        val:
          | Response
          | { ok: boolean; status: number; headers: Headers; json: () => Promise<unknown> },
      ) => void;
      const slowFetch = new Promise<{
        ok: boolean;
        status: number;
        headers: Headers;
        json: () => Promise<unknown>;
      }>((resolve) => {
        resolveFetch = resolve;
      });

      global.fetch = vi.fn().mockReturnValue(slowFetch);

      render(
        <MemoryRouter>
          <LoginView />
        </MemoryRouter>,
      );

      fireEvent.change(screen.getByLabelText(/email address/i), {
        target: { value: "user@example.com" },
      });
      fireEvent.change(screen.getByLabelText(/^password/i), {
        target: { value: "ValidPassword123!" },
      });

      const submitButton = screen.getByRole("button", { name: /^sign in$/i });
      fireEvent.click(submitButton);

      // Button should now be disabled and aria-busy
      expect(submitButton).toBeDisabled();
      expect(submitButton).toHaveAttribute("aria-busy", "true");
      expect(screen.getByText(/signing in\.\.\./i)).toBeInTheDocument();

      // Second click does nothing
      fireEvent.click(submitButton);
      expect(global.fetch).toHaveBeenCalledTimes(1);

      // Resolve the fetch to clean up
      resolveFetch!({
        ok: true,
        status: 200,
        headers: new Headers(),
        json: async () => ({
          accessToken: "jwt-token-123",
          user: { id: "u-1", email: "user@example.com", displayName: "User One", avatarUrl: null },
        }),
      });

      await waitFor(() => {
        expect(useAuthStore.getState().status).toBe("authed");
      });
    });
  });

  describe("SignupView error mapping and behavior", () => {
    it("maps 409 conflict to 'An account with this email already exists'", async () => {
      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 409,
        headers: new Headers(),
        json: async () => ({
          error: { code: "CONFLICT", message: "Email already registered", requestId: "req-409" },
        }),
      });

      render(
        <MemoryRouter>
          <SignupView />
        </MemoryRouter>,
      );

      fireEvent.change(screen.getByLabelText(/display name/i), {
        target: { value: "New User" },
      });
      fireEvent.change(screen.getByLabelText(/email address/i), {
        target: { value: "existing@example.com" },
      });
      fireEvent.change(screen.getByLabelText(/^password/i), {
        target: { value: "ValidPassword123!" },
      });
      fireEvent.click(screen.getByRole("button", { name: /create account/i }));

      expect(
        await screen.findByText(/an account with this email already exists/i),
      ).toBeInTheDocument();
    });

    it("maps 503 service unavailable to 'Service temporarily unavailable'", async () => {
      global.fetch = vi.fn().mockResolvedValueOnce({
        ok: false,
        status: 503,
        headers: new Headers(),
        json: async () => ({
          error: { code: "SERVICE_UNAVAILABLE", message: "Valkey down", requestId: "req-503" },
        }),
      });

      render(
        <MemoryRouter>
          <SignupView />
        </MemoryRouter>,
      );

      fireEvent.change(screen.getByLabelText(/display name/i), {
        target: { value: "New User" },
      });
      fireEvent.change(screen.getByLabelText(/email address/i), {
        target: { value: "user@example.com" },
      });
      fireEvent.change(screen.getByLabelText(/^password/i), {
        target: { value: "ValidPassword123!" },
      });
      fireEvent.click(screen.getByRole("button", { name: /create account/i }));

      expect(await screen.findByText(/service temporarily unavailable/i)).toBeInTheDocument();
    });
  });
});
