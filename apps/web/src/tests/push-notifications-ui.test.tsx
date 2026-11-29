import React from "react";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ProfileView } from "../views/profile-view";
import { useAuthStore } from "../stores/auth";
import { DEV_VAPID_PUBLIC_KEY } from "@empulz/shared";

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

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

describe("Phase 4.1 Push Notifications Web UI Tests", () => {
  const originalNotification = globalThis.Notification;
  const originalServiceWorker = navigator.serviceWorker;

  beforeEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-push-ui",
        email: "pushui@example.com",
        displayName: "Push UI User",
        avatarUrl: null,
      },
      accessToken: "push-token",
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "Notification", {
      value: originalNotification,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, "serviceWorker", {
      value: originalServiceWorker,
      configurable: true,
      writable: true,
    });
    vi.unstubAllGlobals();
  });

  it("enables and disables push notifications by registering /sw.js and subscribing with VAPID public key", async () => {
    let activeSub: {
      endpoint: string;
      toJSON: () => { endpoint: string; keys: { p256dh: string; auth: string } };
      unsubscribe: ReturnType<typeof vi.fn>;
    } | null = null;

    const unsubscribeMock = vi.fn().mockImplementation(async () => {
      activeSub = null;
      return true;
    });

    const subscribeMock = vi.fn().mockImplementation(async () => {
      activeSub = {
        endpoint: "https://push.example.com/sub/browser-1",
        toJSON: () => ({
          endpoint: "https://push.example.com/sub/browser-1",
          keys: { p256dh: "mock-p256dh", auth: "mock-auth" },
        }),
        unsubscribe: unsubscribeMock,
      };
      return activeSub;
    });

    const registration = {
      pushManager: {
        getSubscription: vi.fn().mockImplementation(async () => activeSub),
        subscribe: subscribeMock,
      },
    };

    const registerMock = vi.fn().mockResolvedValue(registration);
    const getRegistrationMock = vi.fn().mockImplementation(async () => registration);

    const requestPermissionMock = vi.fn().mockImplementation(async () => {
      Object.defineProperty(MockNotification, "permission", {
        value: "granted",
        configurable: true,
      });
      return "granted";
    });

    class MockNotification {
      static permission: NotificationPermission = "default";
      static requestPermission = requestPermissionMock;
    }

    Object.defineProperty(globalThis, "Notification", {
      value: MockNotification,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, "serviceWorker", {
      value: {
        register: registerMock,
        getRegistration: getRegistrationMock,
      },
      configurable: true,
      writable: true,
    });

    let subscribedPayload: Record<string, unknown> | null = null;
    let unsubscribedPayload: Record<string, unknown> | null = null;

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        const u = String(url);
        if (u.endsWith("/auth/sessions")) {
          return makeJsonResponse({ sessions: [] });
        }
        if (u.endsWith("/push/vapid-public-key")) {
          return makeJsonResponse({ vapidPublicKey: DEV_VAPID_PUBLIC_KEY });
        }
        if (u.endsWith("/push/subscribe") && init?.method === "POST") {
          subscribedPayload = JSON.parse(init.body as string) as Record<string, unknown>;
          return makeJsonResponse({ ok: true, id: "01936b8e-7c00-7000-8000-000000000099" });
        }
        if (u.endsWith("/push/unsubscribe") && init?.method === "POST") {
          unsubscribedPayload = JSON.parse(init.body as string) as Record<string, unknown>;
          return makeJsonResponse({ ok: true, removed: true });
        }
        return makeJsonResponse({});
      }),
    );

    renderProfile();

    expect(await screen.findByTestId("push-status-badge")).toHaveTextContent("Disabled");

    const enableBtn = screen.getByRole("button", { name: "Enable Push Notifications" });
    fireEvent.click(enableBtn);

    await waitFor(() => {
      expect(screen.getByTestId("push-status-badge")).toHaveTextContent("Enabled");
    });

    expect(requestPermissionMock).toHaveBeenCalledTimes(1);
    expect(registerMock).toHaveBeenCalledWith("/sw.js");
    expect(subscribeMock).toHaveBeenCalledTimes(1);
    expect(subscribedPayload).toMatchObject({
      endpoint: "https://push.example.com/sub/browser-1",
      keys: { p256dh: "mock-p256dh", auth: "mock-auth" },
    });

    // Disable again
    const disableBtn = screen.getByRole("button", { name: "Disable Push Notifications" });
    fireEvent.click(disableBtn);

    await waitFor(() => {
      expect(screen.getByTestId("push-status-badge")).toHaveTextContent("Disabled");
    });
    expect(unsubscribeMock).toHaveBeenCalledTimes(1);
    expect(unsubscribedPayload).toEqual({
      endpoint: "https://push.example.com/sub/browser-1",
    });
  });

  it("shows Blocked in browser status and disables toggle when permission is denied", async () => {
    class DeniedNotification {
      static permission: NotificationPermission = "denied";
      static requestPermission = vi.fn().mockResolvedValue("denied");
    }

    Object.defineProperty(globalThis, "Notification", {
      value: DeniedNotification,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(navigator, "serviceWorker", {
      value: { register: vi.fn(), getRegistration: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
      writable: true,
    });

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(makeJsonResponse({ sessions: [] })));

    renderProfile();

    expect(await screen.findByTestId("push-status-badge")).toHaveTextContent("Blocked in browser");
    expect(screen.getByRole("button", { name: "Enable Push Notifications" })).toBeDisabled();
  });
});
