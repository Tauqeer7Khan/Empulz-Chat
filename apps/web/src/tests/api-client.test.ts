import { describe, it, expect, beforeEach, vi } from "vitest";
import { apiClient, ApiError } from "../lib/api-client";
import { useAuthStore } from "../stores/auth";

describe("apiClient Single-Flight Refresh and Retry", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      status: "authed",
      user: { id: "u-1", email: "user@example.com", displayName: "User One", avatarUrl: null },
      accessToken: "expired-token",
    });
  });

  it("handles 2 concurrent 401 requests with exactly 1 refresh call and retries both requests", async () => {
    let refreshCallCount = 0;
    let endpoint1Calls = 0;
    let endpoint2Calls = 0;

    global.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      // 1. Auth refresh call
      if (url.includes("/api/v1/auth/refresh")) {
        refreshCallCount++;
        // Small delay to ensure both concurrent requests encounter the single flight
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          json: async () => ({ accessToken: "fresh-new-token" }),
        };
      }

      // 2. Request 1
      if (url.includes("/endpoint-1")) {
        endpoint1Calls++;
        const authHeader = (init?.headers as Headers)?.get("Authorization");
        if (authHeader === "Bearer fresh-new-token") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ data: "endpoint-1-success" }),
          };
        }
        return {
          ok: false,
          status: 401,
          headers: new Headers(),
          json: async () => ({ error: { code: "UNAUTHORIZED", message: "Token expired" } }),
        };
      }

      // 3. Request 2
      if (url.includes("/endpoint-2")) {
        endpoint2Calls++;
        const authHeader = (init?.headers as Headers)?.get("Authorization");
        if (authHeader === "Bearer fresh-new-token") {
          return {
            ok: true,
            status: 200,
            headers: new Headers(),
            json: async () => ({ data: "endpoint-2-success" }),
          };
        }
        return {
          ok: false,
          status: 401,
          headers: new Headers(),
          json: async () => ({ error: { code: "UNAUTHORIZED", message: "Token expired" } }),
        };
      }

      return {
        ok: false,
        status: 404,
        headers: new Headers(),
        json: async () => ({ error: { code: "NOT_FOUND", message: "Not found" } }),
      };
    });

    // Fire 2 concurrent requests while access token is expired
    const [res1, res2] = await Promise.all([
      apiClient<{ data: string }>("/endpoint-1"),
      apiClient<{ data: string }>("/endpoint-2"),
    ]);

    expect(res1.data).toBe("endpoint-1-success");
    expect(res2.data).toBe("endpoint-2-success");

    // Exactly 1 refresh call was made for both concurrent 401s
    expect(refreshCallCount).toBe(1);

    // Both original endpoints were called initially, then retried once (total 2 calls each)
    expect(endpoint1Calls).toBe(2);
    expect(endpoint2Calls).toBe(2);

    // Store state now has the refreshed token
    expect(useAuthStore.getState().accessToken).toBe("fresh-new-token");
  });

  it("clears auth store when refresh fails with 401", async () => {
    global.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/api/v1/auth/refresh")) {
        return {
          ok: false,
          status: 401,
          headers: new Headers(),
          json: async () => ({ error: { code: "UNAUTHORIZED", message: "Refresh token revoked" } }),
        };
      }
      return {
        ok: false,
        status: 401,
        headers: new Headers(),
        json: async () => ({ error: { code: "UNAUTHORIZED", message: "Token expired" } }),
      };
    });

    await expect(apiClient("/some-protected-endpoint")).rejects.toThrow(ApiError);

    // State cleared to guest
    expect(useAuthStore.getState().status).toBe("guest");
    expect(useAuthStore.getState().accessToken).toBeNull();
  });
});
