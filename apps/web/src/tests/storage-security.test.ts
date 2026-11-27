import { describe, it, expect, beforeEach } from "vitest";
import { useAuthStore } from "../stores/auth";

describe("Storage Security - In-Memory Only Access Token", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    useAuthStore.setState({
      status: "guest",
      user: null,
      accessToken: null,
    });
  });

  it("never stores access token or user secrets in localStorage or sessionStorage after login", async () => {
    const sensitiveToken = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.super-sensitive-jwt-token";
    const testUser = {
      id: "usr_123456789",
      email: "secure@example.com",
      displayName: "Security Tester",
      avatarUrl: null,
    };

    // Simulate login
    useAuthStore.getState().setAuth(sensitiveToken, testUser);

    // Verify token is in memory store
    expect(useAuthStore.getState().accessToken).toBe(sensitiveToken);
    expect(useAuthStore.getState().status).toBe("authed");

    // 1. Inspect all keys in localStorage
    expect(localStorage.length).toBe(0);
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!;
      const value = localStorage.getItem(key);
      expect(key).not.toMatch(/token|auth|jwt|secret/i);
      expect(value).not.toContain(sensitiveToken);
    }

    // 2. Inspect all keys in sessionStorage
    expect(sessionStorage.length).toBe(0);
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i)!;
      const value = sessionStorage.getItem(key);
      expect(key).not.toMatch(/token|auth|jwt|secret/i);
      expect(value).not.toContain(sensitiveToken);
    }

    // 3. Inspect document.cookie from JS context
    expect(document.cookie).not.toContain(sensitiveToken);
  });
});
