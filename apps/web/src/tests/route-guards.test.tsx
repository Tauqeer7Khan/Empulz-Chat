import React from "react";
import { describe, it, expect, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router";
import { ProtectedRoute, GuestRoute, sanitizeNext } from "../components/route-guards";
import { useAuthStore } from "../stores/auth";

describe("Route Guards and Navigation Sanitization", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "guest",
      user: null,
      accessToken: null,
    });
  });

  describe("sanitizeNext helper", () => {
    it("accepts valid internal paths starting with a single '/'", () => {
      expect(sanitizeNext("/status")).toBe("/status");
      expect(sanitizeNext("/settings/profile")).toBe("/settings/profile");
      expect(sanitizeNext("/channels/general")).toBe("/channels/general");
    });

    it("rejects protocol-relative and external URLs by falling back to '/'", () => {
      expect(sanitizeNext("//evil.com")).toBe("/");
      expect(sanitizeNext("//evil.com/phish")).toBe("/");
      expect(sanitizeNext("https://evil.com")).toBe("/");
      expect(sanitizeNext("http://attacker.com")).toBe("/");
      expect(sanitizeNext("javascript:alert(1)")).toBe("/");
      expect(sanitizeNext("")).toBe("/");
      expect(sanitizeNext(null)).toBe("/");
      expect(sanitizeNext(undefined)).toBe("/");
    });
  });

  describe("ProtectedRoute", () => {
    it("renders SplashScreen with accessible status role while bootstrapping", () => {
      useAuthStore.setState({ status: "bootstrapping" });

      render(
        <MemoryRouter>
          <ProtectedRoute>
            <div>Protected Content</div>
          </ProtectedRoute>
        </MemoryRouter>,
      );

      expect(screen.getByRole("status")).toBeInTheDocument();
      expect(screen.queryByText("Protected Content")).not.toBeInTheDocument();
    });

    it("redirects guest to /login?next=<current path>", () => {
      useAuthStore.setState({ status: "guest" });

      render(
        <MemoryRouter initialEntries={["/settings/profile"]}>
          <Routes>
            <Route
              path="/settings/profile"
              element={
                <ProtectedRoute>
                  <div>Secret Settings</div>
                </ProtectedRoute>
              }
            />
            <Route path="/login" element={<div>Login Page</div>} />
          </Routes>
        </MemoryRouter>,
      );

      expect(screen.getByText("Login Page")).toBeInTheDocument();
      expect(screen.queryByText("Secret Settings")).not.toBeInTheDocument();
    });

    it("renders children when authenticated", () => {
      useAuthStore.setState({
        status: "authed",
        accessToken: "valid-token",
        user: { id: "u1", email: "a@b.com", displayName: "Authed User", avatarUrl: null },
      });

      render(
        <MemoryRouter>
          <ProtectedRoute>
            <div>Protected Content</div>
          </ProtectedRoute>
        </MemoryRouter>,
      );

      expect(screen.getByText("Protected Content")).toBeInTheDocument();
    });
  });

  describe("GuestRoute", () => {
    it("redirects authenticated users away from /login to safe destination", () => {
      useAuthStore.setState({
        status: "authed",
        accessToken: "valid-token",
        user: { id: "u1", email: "a@b.com", displayName: "Authed User", avatarUrl: null },
      });

      render(
        <MemoryRouter initialEntries={["/login?next=%2Fstatus"]}>
          <Routes>
            <Route
              path="/login"
              element={
                <GuestRoute>
                  <div>Login Page</div>
                </GuestRoute>
              }
            />
            <Route path="/status" element={<div>Status Page</div>} />
            <Route path="/" element={<div>Home Page</div>} />
          </Routes>
        </MemoryRouter>,
      );

      expect(screen.getByText("Status Page")).toBeInTheDocument();
      expect(screen.queryByText("Login Page")).not.toBeInTheDocument();
    });

    it("ignores unsafe next parameter when redirecting authenticated user", () => {
      useAuthStore.setState({
        status: "authed",
        accessToken: "valid-token",
        user: { id: "u1", email: "a@b.com", displayName: "Authed User", avatarUrl: null },
      });

      render(
        <MemoryRouter initialEntries={["/login?next=%2F%2Fevil.com"]}>
          <Routes>
            <Route
              path="/login"
              element={
                <GuestRoute>
                  <div>Login Page</div>
                </GuestRoute>
              }
            />
            <Route path="/" element={<div>Home Page</div>} />
          </Routes>
        </MemoryRouter>,
      );

      // Falls back to "/"
      expect(screen.getByText("Home Page")).toBeInTheDocument();
    });

    it("renders guest content when unauthenticated", () => {
      useAuthStore.setState({ status: "guest" });

      render(
        <MemoryRouter>
          <GuestRoute>
            <div>Guest Login Form</div>
          </GuestRoute>
        </MemoryRouter>,
      );

      expect(screen.getByText("Guest Login Form")).toBeInTheDocument();
    });
  });
});
