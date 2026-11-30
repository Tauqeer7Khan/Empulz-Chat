import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as WorkspaceApi from "../../lib/workspace-api";
import { ChannelNotificationPopover } from "./channel-notification-popover";

const { mockGetPref, mockUpdatePref } = vi.hoisted(() => ({
  mockGetPref: vi.fn(),
  mockUpdatePref: vi.fn(),
}));

vi.mock("../../lib/workspace-api", async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceApi>();
  return {
    ...actual,
    getChannelNotificationPreference: mockGetPref,
    updateChannelNotificationPreference: mockUpdatePref,
  };
});

function renderWithQuery(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("ChannelNotificationPopover", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("opens menu and updates preference to mentions_only and muted", async () => {
    mockGetPref.mockResolvedValue({ level: "all", mutedUntil: null });
    mockUpdatePref.mockResolvedValueOnce({ level: "mentions_only", mutedUntil: null });

    renderWithQuery(<ChannelNotificationPopover workspaceId="ws-1" channelId="ch-1" />);

    const bell = await screen.findByTestId("channel-notification-bell");
    fireEvent.click(bell);

    fireEvent.click(screen.getByText("@Mentions Only"));
    await waitFor(() => {
      expect(mockUpdatePref).toHaveBeenCalledWith("ws-1", "ch-1", {
        level: "mentions_only",
        mutedUntil: null,
      });
    });

    mockUpdatePref.mockResolvedValueOnce({
      level: "muted",
      mutedUntil: "2026-11-30T01:00:00.000Z",
    });
    fireEvent.click(screen.getByTestId("channel-notification-bell"));
    fireEvent.click(screen.getByText("For 1 hour"));

    await waitFor(() => {
      expect(mockUpdatePref).toHaveBeenCalledWith(
        "ws-1",
        "ch-1",
        expect.objectContaining({
          level: "muted",
          mutedUntil: expect.any(String),
        }),
      );
    });
  });
});
