import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as WorkspaceApi from "../../../lib/workspace-api";
import { SavedItemsDrawer } from "./saved-items-drawer";

const { mockListSavedMessages, mockSaveMessage, mockUnsaveMessage } = vi.hoisted(() => ({
  mockListSavedMessages: vi.fn(),
  mockSaveMessage: vi.fn(),
  mockUnsaveMessage: vi.fn(),
}));

vi.mock("../../../lib/workspace-api", async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceApi>();
  return {
    ...actual,
    listSavedMessages: mockListSavedMessages,
    saveMessage: mockSaveMessage,
    unsaveMessage: mockUnsaveMessage,
  };
});

function renderWithQuery(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("SavedItemsDrawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders saved items and handles jump and remove actions", async () => {
    mockListSavedMessages.mockResolvedValueOnce({
      items: [
        {
          id: "save-1",
          workspaceId: "ws-1",
          userId: "user-1",
          messageId: "msg-1",
          note: "Follow up tomorrow",
          createdAt: "2026-11-30T00:00:00.000Z",
          message: {
            id: "msg-1",
            channelId: "ch-1",
            channelName: "general",
            author: {
              id: "user-2",
              displayName: "Alice",
              avatarUrl: null,
            },
            body: "Deploy checklist is ready",
            createdAt: "2026-11-29T23:00:00.000Z",
          },
        },
      ],
      nextCursor: null,
    });
    mockUnsaveMessage.mockResolvedValueOnce(undefined);

    const onJumpToMessage = vi.fn();
    const onClose = vi.fn();

    renderWithQuery(
      <SavedItemsDrawer workspaceId="ws-1" onJumpToMessage={onJumpToMessage} onClose={onClose} />,
    );

    expect(await screen.findByText("Deploy checklist is ready")).toBeTruthy();
    expect(screen.getByText("#general")).toBeTruthy();
    expect(screen.getByText(/Follow up tomorrow/i)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /jump to message/i }));
    expect(onJumpToMessage).toHaveBeenCalledWith("ch-1", "msg-1");

    mockListSavedMessages.mockResolvedValueOnce({ items: [], nextCursor: null });
    fireEvent.click(screen.getByRole("button", { name: /remove/i }));
    await waitFor(() => {
      expect(mockUnsaveMessage).toHaveBeenCalledWith("ws-1", "msg-1");
    });
  });

  it("renders empty state when there are no saved items", async () => {
    mockListSavedMessages.mockResolvedValueOnce({
      items: [],
      nextCursor: null,
    });

    renderWithQuery(
      <SavedItemsDrawer workspaceId="ws-1" onJumpToMessage={vi.fn()} onClose={vi.fn()} />,
    );

    expect(await screen.findByText(/no saved items yet/i)).toBeTruthy();
  });
});
