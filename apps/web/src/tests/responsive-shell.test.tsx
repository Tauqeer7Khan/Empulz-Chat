import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { queryClient } from "../lib/query-client";
import { useAuthStore } from "../stores/auth";
import { useUiStore } from "../stores/ui";
import { WorkspaceShell } from "../views/workspace-shell";

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

function stubSmallViewportMatchMedia(matchesSmall = true) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes("max-width: 1023px") ? matchesSmall : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function stubWorkspaceFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockImplementation(async (url: string) => {
      if (url === "/api/v1/workspaces") {
        return makeJsonResponse({
          workspaces: [{ id: "ws-1", name: "Empulz Core", slug: "empulz-core", role: "owner" }],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/channels") {
        return makeJsonResponse({
          channels: [
            {
              id: "chan-general",
              workspaceId: "ws-1",
              name: "general",
              type: "public",
              topic: "Company announcements",
              isDefault: true,
              isMember: true,
              createdBy: "u-1",
              archivedAt: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              hasUnread: false,
              mentionCount: 0,
            },
            {
              id: "chan-eng",
              workspaceId: "ws-1",
              name: "engineering",
              type: "public",
              topic: "Engineering",
              isDefault: false,
              isMember: true,
              createdBy: "u-1",
              archivedAt: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              hasUnread: false,
              mentionCount: 0,
            },
          ],
        });
      }
      if (url.includes("/members")) {
        return makeJsonResponse({
          members: [
            {
              id: "u-1",
              userId: "u-1",
              displayName: "Jordan Lee",
              avatarUrl: null,
              role: "owner",
              joinedAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/presence") {
        return makeJsonResponse({ presence: {} });
      }
      if (url.includes("/messages") && !url.includes("events")) {
        return makeJsonResponse({
          messages: [
            {
              id: "01900000-0000-7000-8000-000000000001",
              channelId: "chan-general",
              authorId: "u-1",
              author: { displayName: "Jordan Lee" },
              kind: "user",
              body: "Mobile responsive check message",
              createdAt: "2026-01-02T10:00:00.000Z",
              editedAt: null,
              deletedAt: null,
              reactions: [],
              mentions: [],
            },
          ],
          hasMore: false,
        });
      }
      if (url.includes("/pins") || url.includes("/scheduled-messages")) {
        return makeJsonResponse({ messages: [], scheduledMessages: [] });
      }
      if (url.includes("/saved-messages")) {
        return makeJsonResponse({ items: [], nextCursor: null });
      }
      return makeJsonResponse({});
    }),
  );
}

describe("Responsive WorkspaceShell (Phone, Tablet & Desktop)", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    document.body.style.overflow = "";
    stubSmallViewportMatchMedia(true);
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-1",
        email: "jordan@empulz.test",
        displayName: "Jordan Lee",
        avatarUrl: null,
      },
      accessToken: "mem-token",
    });
    useUiStore.setState({
      sidebarOpen: true,
      drawerOpen: false,
      pinsOpen: false,
      savedItemsOpen: false,
      activeThreadParentId: null,
      searchOpen: false,
      quickSwitcherOpen: false,
      toast: null,
      mainNavFilter: "channel",
      highlightedMessageId: null,
    });
    stubWorkspaceFetch();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.style.overflow = "";
  });

  it("renders accessible mobile toggle, opens/closes off-canvas sidebar, locks body scroll, and keeps feed rendered", async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/w/ws-1/c/chan-general"]}>
          <Routes>
            <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const toggle = await screen.findByTestId("mobile-sidebar-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle.className).toContain("min-h-[44px]");
    expect(toggle.className).toContain("min-w-[44px]");

    const sidebarContainer = screen.getByTestId("responsive-sidebar-container");
    expect(sidebarContainer.className).toContain("-translate-x-full");
    expect(document.body.style.overflow).toBe("");

    // Existing feed & composer still render
    expect(await screen.findByText("Mobile responsive check message")).toBeInTheDocument();

    // Open mobile sidebar
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(sidebarContainer.className).toContain("translate-x-0");
    expect(document.body.style.overflow).toBe("hidden");

    // Backdrop closes sidebar and unlocks body scroll
    const backdrop = screen.getByTestId("mobile-sidebar-backdrop");
    fireEvent.click(backdrop);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(sidebarContainer.className).toContain("-translate-x-full");
    expect(document.body.style.overflow).toBe("");

    // Re-open sidebar and tap a channel link -> auto-closes overlay
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const engLink = await screen.findByRole("link", { name: /engineering/i });
    fireEvent.click(engLink);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "engineering" })).toBeInTheDocument();
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(document.body.style.overflow).toBe("");

    // Opening right context drawer locks body scroll; tapping backdrop closes it
    fireEvent.click(screen.getByRole("button", { name: "Open members drawer" }));
    const drawerBackdrop = await screen.findByTestId("mobile-drawer-backdrop");
    expect(document.body.style.overflow).toBe("hidden");
    fireEvent.click(drawerBackdrop);
    expect(screen.queryByTestId("mobile-drawer-backdrop")).not.toBeInTheDocument();
    expect(document.body.style.overflow).toBe("");
  });
});
