import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as WorkspaceApi from "../../../lib/workspace-api";
import { CreateGroupDmModal } from "./create-group-dm-modal";

const { mockCreateGroupDm, mockCreateOrGetDm } = vi.hoisted(() => ({
  mockCreateGroupDm: vi.fn(),
  mockCreateOrGetDm: vi.fn(),
}));

vi.mock("../../../lib/workspace-api", async (importOriginal) => {
  const actual = await importOriginal<typeof WorkspaceApi>();
  return {
    ...actual,
    createGroupDm: mockCreateGroupDm,
    createOrGetDm: mockCreateOrGetDm,
  };
});

function renderWithQuery(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

describe("CreateGroupDmModal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("selects multiple members as chips, shows group name input at 2+, and submits", async () => {
    mockCreateGroupDm.mockResolvedValueOnce({
      id: "gdm-1",
      workspaceId: "ws-1",
      type: "dm",
      isGroupDm: true,
      name: "Launch Squad",
      createdAt: "2026-11-30T00:00:00.000Z",
      isMember: true,
    });

    const onCreated = vi.fn();
    const onOpenChange = vi.fn();

    renderWithQuery(
      <CreateGroupDmModal
        open={true}
        onOpenChange={onOpenChange}
        workspaceId="ws-1"
        currentUserId="u-1"
        members={[
          {
            id: "u-1",
            displayName: "Alice",
            email: "alice@test.local",
            role: "owner",
            avatarUrl: null,
            joinedAt: "2026-11-30T00:00:00.000Z",
          },
          {
            id: "u-2",
            displayName: "Bob",
            email: "bob@test.local",
            role: "member",
            avatarUrl: null,
            joinedAt: "2026-11-30T00:00:00.000Z",
          },
          {
            id: "u-3",
            displayName: "Charlie",
            email: "charlie@test.local",
            role: "member",
            avatarUrl: null,
            joinedAt: "2026-11-30T00:00:00.000Z",
          },
        ]}
        onCreated={onCreated}
      />,
    );

    expect(screen.getByTestId("group-dm-counter").textContent).toBe("0 of 8 members selected");

    fireEvent.click(screen.getByText("Bob"));
    expect(screen.getByTestId("group-dm-counter").textContent).toBe("1 of 8 members selected");
    expect(screen.queryByLabelText(/group name/i)).toBeNull();

    fireEvent.click(screen.getByText("Charlie"));
    expect(screen.getByTestId("group-dm-counter").textContent).toBe("2 of 8 members selected");
    expect(screen.getByTestId("selected-member-chips").textContent).toContain("Bob");
    expect(screen.getByTestId("selected-member-chips").textContent).toContain("Charlie");

    const nameInput = screen.getByLabelText(/group name/i);
    fireEvent.change(nameInput, { target: { value: "Launch Squad" } });

    fireEvent.click(screen.getByRole("button", { name: /create group dm/i }));

    await waitFor(() => {
      expect(mockCreateGroupDm).toHaveBeenCalledWith("ws-1", {
        memberIds: ["u-2", "u-3"],
        name: "Launch Squad",
      });
    });

    expect(onCreated).toHaveBeenCalledWith("gdm-1");
  });
});
