import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MeetingBanner } from "./MeetingBanner";
import { extractConferenceUrl } from "./meetingService";
import { useMeetingStore, useUpcomingMeeting } from "./useUpcomingMeeting";
import { useAuthStore } from "../../stores/auth";

function makeJsonResponse(data: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => data,
  } as Response;
}

function LiveMeetingHarness({ workspaceId }: { workspaceId: string }) {
  const state = useUpcomingMeeting({ workspaceId });
  return (
    <MeetingBanner
      meeting={state.meeting}
      now={state.now}
      isSnoozed={state.isSnoozed}
      expanded={true}
      calendarConnected={state.calendarConnected}
      onExpandedChange={state.setExpanded}
      onSnooze={state.snooze}
      onMute={state.mute}
      onToggleReminder={state.toggleReminder}
      onJoin={state.join}
      onOpenChannel={() => {}}
    />
  );
}

describe("Meetings Live Google Calendar Integration", () => {
  beforeEach(() => {
    useAuthStore.setState({
      user: {
        id: "user-1",
        email: "alice@empulz.test",
        displayName: "Alice",
        avatarUrl: null,
        emailVerified: true,
      },
      accessToken: "test-token",
    });
    useMeetingStore.setState({
      previewUserId: null,
      previewState: "live",
      previewOffset: 0,
      clock: Date.now(),
      expanded: true,
      isMuted: false,
      snoozedUntil: null,
      remindBeforeMinutes: null,
      unreadUserIds: [],
      lastAction: "",
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("extracts Google Meet, Zoom, and MS Teams links from calendar events", () => {
    expect(
      extractConferenceUrl({
        hangoutLink: "https://meet.google.com/abc-defg-hij",
      }),
    ).toBe("https://meet.google.com/abc-defg-hij");

    expect(
      extractConferenceUrl({
        location: "Join via https://us02web.zoom.us/j/1234567890",
      }),
    ).toBe("https://us02web.zoom.us/j/1234567890");

    expect(
      extractConferenceUrl({
        description:
          "Teams call: https://teams.microsoft.com/l/meetup-join/19%3ameeting_123/0?context=abc",
      }),
    ).toBe("https://teams.microsoft.com/l/meetup-join/19%3ameeting_123/0?context=abc");
  });

  it("renders live upcoming meeting from Migration 0037 Google Calendar API with Join Call button", async () => {
    const now = Date.now();
    const startsAt = new Date(now + 10 * 60_000).toISOString();
    const endsAt = new Date(now + 40 * 60_000).toISOString();

    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes("/integrations/google/status")) {
          return makeJsonResponse({
            connected: true,
            id: "11111111-1111-4111-8111-111111111111",
            googleEmail: "alice@gmail.com",
            workspaceId: null,
            lastSyncedAt: new Date(now).toISOString(),
            remindersEnabled: true,
            reminderLeadMinutes: 10,
            reminderSoundEnabled: true,
            dailyDigestEnabled: false,
            dailyDigestTime: "08:30",
            dailyDigestTimezone: "UTC",
          });
        }
        if (url.includes("/integrations/google/events")) {
          return makeJsonResponse({
            events: [
              {
                id: "22222222-2222-4222-8222-222222222222",
                connectionId: "11111111-1111-4111-8111-111111111111",
                googleEventId: "gcal-1",
                summary: "Live Sprint Sync",
                description: "Zoom link: https://us02web.zoom.us/j/987654321",
                location: null,
                meetingLink: "https://us02web.zoom.us/j/987654321",
                startTime: startsAt,
                endTime: endsAt,
                isAllDay: false,
                status: "confirmed",
                attendees: [{ email: "alice@gmail.com", displayName: "Alice" }],
                reminderSentAt: null,
                lastDigestDate: null,
              },
            ],
          });
        }
        return makeJsonResponse({ error: { message: "Not found" } }, 404);
      }),
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <LiveMeetingHarness workspaceId="ws-live-1" />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Live Sprint Sync")).toBeTruthy();
    });
    const joinLink = screen.getByRole("link", { name: /Join Call/i });
    expect(joinLink.getAttribute("href")).toBe("https://us02web.zoom.us/j/987654321");
    expect(joinLink.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("handles disconnected state gracefully with Connect Google Calendar in Settings prompt", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.includes("/integrations/google/status")) {
          return makeJsonResponse({ error: { code: "NOT_FOUND", message: "Not connected" } }, 404);
        }
        return makeJsonResponse({ error: { message: "Not found" } }, 404);
      }),
    );

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <LiveMeetingHarness workspaceId="ws-live-2" />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Connect Google Calendar in Settings to see upcoming meetings\./i),
      ).toBeTruthy();
    });
  });
});
