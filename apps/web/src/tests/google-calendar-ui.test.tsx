import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CalendarEventDto, UserCalendarConnectionStatusDto } from "@empulz/shared";
import { GoogleCalendarSettings } from "../components/settings/google-calendar-settings";
import {
  MEETING_DRAWER_EXPANDED_KEY,
  MEETING_MUTED_IDS_KEY,
  PinnedMeetingDrawer,
} from "../components/workspace/pinned-meeting-drawer";

const mockGetCalendarStatus = vi.fn();
const mockGetGoogleAuthUrl = vi.fn();
const mockUpdateCalendarPreferences = vi.fn();
const mockDisconnectCalendar = vi.fn();
const mockTriggerCalendarSync = vi.fn();

vi.mock("../lib/calendar-api", () => ({
  getCalendarStatus: (...args: unknown[]) => mockGetCalendarStatus(...args),
  getGoogleAuthUrl: (...args: unknown[]) => mockGetGoogleAuthUrl(...args),
  updateCalendarPreferences: (...args: unknown[]) => mockUpdateCalendarPreferences(...args),
  disconnectCalendar: (...args: unknown[]) => mockDisconnectCalendar(...args),
  triggerCalendarSync: (...args: unknown[]) => mockTriggerCalendarSync(...args),
  getUpcomingEvents: vi.fn().mockResolvedValue([]),
}));

function renderWithQuery(ui: React.ReactElement) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

const disconnectedStatus: UserCalendarConnectionStatusDto = {
  connected: false,
  id: null,
  googleEmail: null,
  workspaceId: null,
  lastSyncedAt: null,
  remindersEnabled: true,
  reminderLeadMinutes: 60,
  reminderSoundEnabled: true,
  dailyDigestEnabled: true,
  dailyDigestTime: "08:00",
  dailyDigestTimezone: "UTC",
};

const connectedStatus: UserCalendarConnectionStatusDto = {
  connected: true,
  id: "11111111-1111-4111-8111-111111111111",
  googleEmail: "alice@gmail.com",
  workspaceId: null,
  lastSyncedAt: "2026-12-01T10:00:00.000Z",
  remindersEnabled: true,
  reminderLeadMinutes: 60,
  reminderSoundEnabled: true,
  dailyDigestEnabled: true,
  dailyDigestTime: "08:00",
  dailyDigestTimezone: "UTC",
};

function makeEvent(nowMs: number, offsetMinutes: number): CalendarEventDto {
  return {
    id: "ev-1",
    connectionId: "conn-1",
    googleEventId: "g-1",
    summary: "Design Review",
    description: "Reviewing Q4 architecture and component hierarchy.",
    location: null,
    meetingLink: "https://meet.google.com/abc-defg-hij",
    startTime: new Date(nowMs + offsetMinutes * 60_000).toISOString(),
    endTime: new Date(nowMs + (offsetMinutes + 30) * 60_000).toISOString(),
    isAllDay: false,
    status: "confirmed",
    attendees: [
      { displayName: "Alex Chen", email: "alex@example.com" },
      { displayName: "Sarah", email: "sarah@example.com" },
      { displayName: "Sam", email: "sam@example.com" },
      { displayName: "Priya", email: "priya@example.com" },
    ],
    reminderSentAt: null,
    lastDigestDate: null,
  };
}

describe("Google Calendar UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
  });

  it("renders Connect Google Calendar button when disconnected", async () => {
    mockGetCalendarStatus.mockResolvedValue(disconnectedStatus);

    renderWithQuery(<GoogleCalendarSettings />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Connect Google Calendar/i })).toBeInTheDocument();
    });
  });

  it("renders connected settings, updates reminder preferences, and hides Daily Digest", async () => {
    mockGetCalendarStatus.mockResolvedValue(connectedStatus);
    mockUpdateCalendarPreferences
      .mockResolvedValueOnce({
        ...connectedStatus,
        reminderLeadMinutes: 15,
      })
      .mockResolvedValueOnce({
        ...connectedStatus,
        reminderLeadMinutes: 15,
        reminderSoundEnabled: false,
      });

    renderWithQuery(<GoogleCalendarSettings />);

    await waitFor(() => {
      expect(screen.getByText("alice@gmail.com")).toBeInTheDocument();
    });

    expect(screen.queryByLabelText("Daily Schedule Preview")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Lead Time"), { target: { value: "15" } });
    await waitFor(() => {
      expect(mockUpdateCalendarPreferences).toHaveBeenCalledWith({ reminderLeadMinutes: 15 });
    });

    fireEvent.click(screen.getByLabelText("Notification Sound"));
    await waitFor(() => {
      expect(mockUpdateCalendarPreferences).toHaveBeenCalledWith({ reminderSoundEnabled: false });
    });
  });

  it("renders collapsed PinnedMeetingDrawer, expands/collapses details, and links Join Google Meet", () => {
    const nowMs = Date.UTC(2026, 11, 1, 10, 0, 0);
    const events = [makeEvent(nowMs, 25)];

    renderWithQuery(<PinnedMeetingDrawer events={events} nowMs={nowMs} soundEnabled={false} />);

    expect(screen.getByTestId("pinned-meeting-drawer")).toBeInTheDocument();
    expect(screen.getByText("Design Review")).toBeInTheDocument();
    expect(screen.getByText(/Starts in 25m/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Join Google Meet/i })).toHaveAttribute(
      "href",
      "https://meet.google.com/abc-defg-hij",
    );

    fireEvent.click(screen.getByRole("button", { name: /View Details/i }));
    expect(screen.getByText(/Meeting Reminder: Upcoming Meeting/i)).toBeInTheDocument();
    expect(screen.getByText(/Alex Chen, Sarah \(\+2 others\)/)).toBeInTheDocument();
    expect(window.localStorage.getItem(MEETING_DRAWER_EXPANDED_KEY)).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: /Minimize/i }));
    expect(screen.queryByText(/Meeting Reminder: Upcoming Meeting/i)).not.toBeInTheDocument();
    expect(window.localStorage.getItem(MEETING_DRAWER_EXPANDED_KEY)).toBe("false");
  });

  it("supports Mute This Meeting and Remind 5m Before actions", () => {
    const nowMs = Date.UTC(2026, 11, 1, 10, 0, 0);
    const events = [makeEvent(nowMs, 25)];

    renderWithQuery(<PinnedMeetingDrawer events={events} nowMs={nowMs} soundEnabled={false} />);

    fireEvent.click(screen.getByRole("button", { name: /View Details/i }));

    fireEvent.click(screen.getByRole("button", { name: /Mute This Meeting/i }));
    expect(screen.getByRole("button", { name: /Muted/i })).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem(MEETING_MUTED_IDS_KEY) ?? "{}")).toEqual({
      "ev-1": true,
    });

    fireEvent.click(screen.getByRole("button", { name: /Remind 5m Before/i }));
    expect(screen.queryByText(/Meeting Reminder: Upcoming Meeting/i)).not.toBeInTheDocument();
    expect(screen.getByText(/Snoozed/i)).toBeInTheDocument();
  });

  it("auto-dismisses when meeting is more than 10 minutes past start time", () => {
    const nowMs = Date.UTC(2026, 11, 1, 10, 0, 0);
    const events = [makeEvent(nowMs, -11)];

    renderWithQuery(<PinnedMeetingDrawer events={events} nowMs={nowMs} soundEnabled={false} />);

    expect(screen.queryByTestId("pinned-meeting-drawer")).not.toBeInTheDocument();
  });
});
