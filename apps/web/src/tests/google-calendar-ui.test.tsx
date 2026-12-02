import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CalendarEventDto, UserCalendarConnectionStatusDto } from "@empulz/shared";
import { GoogleCalendarSettings } from "../components/settings/google-calendar-settings";
import { UpcomingMeetingBanner } from "../components/workspace/upcoming-meeting-banner";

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

describe("Google Calendar UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders Connect Google Calendar button when disconnected", async () => {
    mockGetCalendarStatus.mockResolvedValue(disconnectedStatus);

    renderWithQuery(<GoogleCalendarSettings />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: /Connect Google Calendar/i })).toBeInTheDocument();
    });
  });

  it("renders connected settings and updates reminder/digest preferences", async () => {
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

    fireEvent.change(screen.getByLabelText("Lead Time"), { target: { value: "15" } });
    await waitFor(() => {
      expect(mockUpdateCalendarPreferences).toHaveBeenCalledWith({ reminderLeadMinutes: 15 });
    });

    fireEvent.click(screen.getByLabelText("Notification Sound"));
    await waitFor(() => {
      expect(mockUpdateCalendarPreferences).toHaveBeenCalledWith({ reminderSoundEnabled: false });
    });
  });

  it("renders UpcomingMeetingBanner when a meeting starts within 2 hours", () => {
    const nowMs = Date.UTC(2026, 11, 1, 10, 0, 0);
    const events: CalendarEventDto[] = [
      {
        id: "ev-1",
        connectionId: "conn-1",
        googleEventId: "g-1",
        summary: "Design Review",
        description: null,
        location: null,
        meetingLink: "https://meet.google.com/abc-defg-hij",
        startTime: new Date(nowMs + 25 * 60_000).toISOString(),
        endTime: new Date(nowMs + 55 * 60_000).toISOString(),
        isAllDay: false,
        status: "confirmed",
        attendees: [],
        reminderSentAt: null,
        lastDigestDate: null,
      },
    ];

    renderWithQuery(<UpcomingMeetingBanner events={events} nowMs={nowMs} />);

    expect(screen.getByTestId("upcoming-meeting-banner")).toBeInTheDocument();
    expect(screen.getByText("Design Review")).toBeInTheDocument();
    expect(screen.getByText(/Starts in 25m/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Join Google Meet/i })).toHaveAttribute(
      "href",
      "https://meet.google.com/abc-defg-hij",
    );
  });
});
