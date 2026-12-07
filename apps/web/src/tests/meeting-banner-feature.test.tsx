import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PreviewTools } from "../features/meetings/PreviewTools";
import { getMeetingAccess } from "../features/meetings/meetingService";
import { useMeetingStore } from "../features/meetings/useUpcomingMeeting";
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

function resetMeetingStore() {
  useMeetingStore.setState({
    previewUserId: null,
    expanded: false,
    isMuted: false,
    snoozedUntil: null,
    remindBeforeMinutes: null,
    unreadUserIds: ["alex", "priya"],
    lastAction: "",
  });
  useMeetingStore.getState().setPreview("upcoming-soon");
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
              topic: "Company-wide announcements",
              isDefault: true,
              isMember: true,
              createdBy: "u-alex",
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
              createdBy: "u-alex",
              archivedAt: null,
              createdAt: "2026-01-01T00:00:00.000Z",
              hasUnread: false,
              mentionCount: 0,
            },
          ],
        });
      }
      if (url === "/api/v1/workspaces/ws-1/members") {
        return makeJsonResponse({
          members: [
            {
              id: "u-alex",
              displayName: "Alex Mercer",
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
        return makeJsonResponse({ messages: [], hasMore: false });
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

function renderWorkspaceApp(initialPath = "/w/ws-1/c/chan-general") {
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>
        <PreviewTools />
        <Routes>
          <Route path="/w/:workspaceId" element={<WorkspaceShell />} />
          <Route path="/w/:workspaceId/c/:channelId" element={<WorkspaceShell />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Upcoming Meeting Banner & Google Meet Channel Feature", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    queryClient.clear();
    localStorage.clear();
    sessionStorage.clear();
    resetMeetingStore();
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-alex",
        email: "owner@empulz-demo.invalid",
        displayName: "Alex Mercer",
        avatarUrl: null,
      },
      accessToken: "mem-access-token",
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
    vi.useRealTimers();
  });

  it("gates meetUrl at the data layer for non-invited users", () => {
    const alexAccess = getMeetingAccess("alex");
    expect(alexAccess.isInvited).toBe(true);
    expect(alexAccess.meetUrl).toBe("https://meet.google.com/abc-defg-hij");

    const elenaAccess = getMeetingAccess("elena");
    expect(elenaAccess.isInvited).toBe(false);
    expect(elenaAccess.meeting).toBeNull();
    expect(elenaAccess.meetUrl).toBeUndefined();
  });

  it("shows banner once, preserves expanded state across channel switches, and handles Escape/Snooze/Mute/Remind", async () => {
    renderWorkspaceApp("/w/ws-1/c/chan-general");

    const banner = await screen.findByTestId("upcoming-meeting-banner");
    expect(banner).toHaveAttribute("data-state", "soon");

    // Collapsed initially
    const summaryBtn = within(banner).getByRole("button", { name: /Upcoming meeting/i });
    expect(summaryBtn).toHaveAttribute("aria-expanded", "false");

    // Expand banner
    fireEvent.click(summaryBtn);
    const collapseBtn = within(banner).getByRole("button", { name: /Collapse/i });
    expect(collapseBtn).toHaveAttribute("aria-expanded", "true");
    expect(
      within(banner).getByText("Reviewing Supabase schema & WebSocket scale test."),
    ).toBeInTheDocument();

    // Join Google Meet link attributes
    const joinLink = within(banner).getByRole("link", { name: /Join Google Meet/i });
    expect(joinLink).toHaveAttribute("href", "https://meet.google.com/abc-defg-hij");
    expect(joinLink).toHaveAttribute("target", "_blank");
    expect(joinLink).toHaveAttribute("rel", "noopener noreferrer");

    // Switch channel -> banner stays mounted (same DOM node) & remains expanded
    const engLink = await screen.findByRole("link", { name: /engineering/i });
    fireEvent.click(engLink);
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "engineering" })).toBeInTheDocument();
    });
    expect(screen.getByTestId("upcoming-meeting-banner")).toBe(banner);
    expect(within(banner).getByRole("button", { name: /Collapse/i })).toHaveAttribute(
      "aria-expanded",
      "true",
    );

    // Remind me 5m before toggles aria-pressed
    const remindBtn = within(banner).getByRole("button", { name: /Remind me 5m before/i });
    fireEvent.click(remindBtn);
    expect(within(banner).getByRole("button", { name: /Reminder set/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    // Snooze menu opens & supports keyboard + snooze collapses & hides banner
    const snoozeTrigger = within(banner).getByRole("button", { name: /Snooze/i });
    fireEvent.click(snoozeTrigger);
    const menu = screen.getByRole("menu", { name: "Snooze meeting" });
    const fiveMinItem = within(menu).getByRole("menuitem", { name: "5 minutes" });
    fireEvent.keyDown(fiveMinItem, { key: "ArrowDown" });
    fireEvent.keyDown(fiveMinItem, { key: "Escape" });
    expect(screen.queryByRole("menu", { name: "Snooze meeting" })).not.toBeInTheDocument();

    fireEvent.click(snoozeTrigger);
    fireEvent.click(screen.getByRole("menuitem", { name: "5 minutes" }));
    expect(screen.queryByTestId("upcoming-meeting-banner")).not.toBeInTheDocument();

    // Switch preview back to upcoming-soon -> expand -> Escape collapses
    act(() => {
      useMeetingStore.getState().setPreview("upcoming-soon");
    });
    const bannerAgain = await screen.findByTestId("upcoming-meeting-banner");
    fireEvent.click(within(bannerAgain).getByRole("button", { name: /Upcoming meeting/i }));
    fireEvent.keyDown(bannerAgain, { key: "Escape" });
    expect(within(bannerAgain).getByRole("button", { name: /Upcoming meeting/i })).toHaveAttribute(
      "aria-expanded",
      "false",
    );

    // Mute sets Undo toast and Undo restores banner
    fireEvent.click(within(bannerAgain).getByRole("button", { name: /Upcoming meeting/i }));
    fireEvent.click(within(bannerAgain).getByRole("button", { name: /Mute this meeting/i }));
    expect(screen.queryByTestId("upcoming-meeting-banner")).not.toBeInTheDocument();
    expect(useUiStore.getState().toast?.message).toBe("Meeting muted");
    expect(useUiStore.getState().toast?.actionLabel).toBe("Undo");

    act(() => {
      useUiStore.getState().toast?.onAction?.();
    });
    expect(await screen.findByTestId("upcoming-meeting-banner")).toBeInTheDocument();
  });

  it("shows amber, green pulsing dot, and animates out on ended state", async () => {
    renderWorkspaceApp("/w/ws-1/c/chan-general");

    const banner = await screen.findByTestId("upcoming-meeting-banner");
    expect(banner).toHaveAttribute("data-state", "soon");

    act(() => {
      useMeetingStore.getState().setPreview("in-progress");
    });
    expect(banner).toHaveAttribute("data-state", "in-progress");
    expect(banner.querySelector(".presence-pulse")).toBeTruthy();

    vi.useFakeTimers();
    act(() => {
      useMeetingStore.getState().setPreview("ended");
    });
    expect(banner).toHaveClass("is-ending");

    act(() => {
      vi.advanceTimersByTime(220);
    });
    expect(screen.queryByTestId("upcoming-meeting-banner")).not.toBeInTheDocument();
  });

  it("shows Google Meet row with red unread badge, clears on open, highlights active user mention, and unmutes from channel header", async () => {
    renderWorkspaceApp("/w/ws-1/c/chan-general");

    const meetRow = await screen.findByRole("link", { name: "Google Meet, 1 unread mention" });
    expect(meetRow).toBeInTheDocument();

    // Open Google Meet via "Open meeting channel" from expanded banner
    const banner = screen.getByTestId("upcoming-meeting-banner");
    fireEvent.click(within(banner).getByRole("button", { name: /Upcoming meeting/i }));
    fireEvent.click(within(banner).getByRole("button", { name: /Open meeting channel/i }));

    // Badge clears, heading switches to Google Meet, pinned details + invite message render
    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Google Meet" })).toBeInTheDocument();
    });
    expect(screen.getByRole("link", { name: "Google Meet" })).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Google Meet, 1 unread mention" }),
    ).not.toBeInTheDocument();

    // Pinned meeting details at top
    const detailsSection = screen.getByRole("region", { name: "Meeting details" });
    expect(
      within(detailsSection).getByRole("heading", { name: "Client Architecture Presentation" }),
    ).toBeInTheDocument();
    expect(
      within(detailsSection).getByRole("link", { name: /Join Google Meet/i }),
    ).toBeInTheDocument();

    // Seeded invite message highlights Alex Mercer (current user) vs Priya Nair
    const alexMention = screen.getByText("@Alex Mercer");
    const priyaMention = screen.getByText("@Priya Nair");
    expect(alexMention.className).toContain("bg-primary/20");
    expect(priyaMention.className).toContain("bg-[var(--accent-primary-soft)]");

    // Switch preview user to Priya Nair -> Priya mention becomes highlighted instead of Alex
    const userSelect = screen.getByLabelText("Current user");
    fireEvent.change(userSelect, { target: { value: "priya" } });
    await waitFor(() => {
      expect(screen.getByText("@Priya Nair").className).toContain("bg-primary/20");
    });
    expect(screen.getByText("@Alex Mercer").className).toContain("bg-[var(--accent-primary-soft)]");

    // Mute meeting -> Unmute button appears in standard channel header and details strip
    fireEvent.click(
      within(screen.getByTestId("upcoming-meeting-banner")).getByRole("button", {
        name: /Mute this meeting/i,
      }),
    );
    const unmuteButtons = screen.getAllByRole("button", { name: /Unmute meeting/i });
    expect(unmuteButtons.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(unmuteButtons[0]!);
    expect(await screen.findByTestId("upcoming-meeting-banner")).toBeInTheDocument();
  });

  it("hides banner and Google Meet row from Elena Rostova and shows only restricted state at channel URL", async () => {
    useAuthStore.setState({
      status: "authed",
      user: {
        id: "u-elena",
        email: "admin@empulz-demo.invalid",
        displayName: "Elena Rostova",
        avatarUrl: null,
      },
      accessToken: "mem-access-token",
    });

    renderWorkspaceApp("/w/ws-1/c/google-meet");

    expect(await screen.findByText("You're not invited to this meeting")).toBeInTheDocument();
    expect(screen.queryByTestId("upcoming-meeting-banner")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Google Meet/i })).not.toBeInTheDocument();
    expect(screen.queryByText("Client Architecture Presentation")).not.toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("meet.google.com/abc-defg-hij");
  });
});
