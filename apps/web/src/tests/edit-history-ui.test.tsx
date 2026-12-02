import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MessageList } from "../components/messages/message-list";
import type { CachedMessage } from "../lib/message-cache";
import * as messagesApi from "../lib/messages-api";
import type { WorkspaceMemberDto } from "../lib/workspace-api";

const noopAsync = async () => {};
const noop = () => {};

const members: WorkspaceMemberDto[] = [
  {
    id: "user-author",
    displayName: "Author User",
    avatarUrl: null,
    role: "member",
    joinedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "user-admin",
    displayName: "Admin User",
    avatarUrl: null,
    role: "admin",
    joinedAt: "2026-01-01T00:00:00.000Z",
  },
  {
    id: "user-peer",
    displayName: "Peer User",
    avatarUrl: null,
    role: "member",
    joinedAt: "2026-01-01T00:00:00.000Z",
  },
];

const editedMessage: CachedMessage = {
  id: "msg-edited-1",
  channelId: "chan-1",
  authorId: "user-author",
  author: { displayName: "Author User" },
  kind: "user",
  body: "Current latest text",
  createdAt: "2026-01-02T10:00:00.000Z",
  editedAt: "2026-01-02T10:05:00.000Z",
  deletedAt: null,
  reactions: [],
  mentions: [],
};

describe("Edit history UI", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("opens edit history dialog for author and renders previous versions as plain text newest first", async () => {
    const listEditsSpy = vi.spyOn(messagesApi, "listMessageEdits").mockResolvedValue({
      edits: [
        {
          id: "edit-2",
          messageId: "msg-edited-1",
          previousBody: "<script>alert('xss')</script> v2",
          editedBy: "user-author",
          editedByName: "Author User",
          editedAt: "2026-01-02T10:04:00.000Z",
        },
        {
          id: "edit-1",
          messageId: "msg-edited-1",
          previousBody: "Initial v1",
          editedBy: "user-author",
          editedByName: "Author User",
          editedAt: "2026-01-02T10:02:00.000Z",
        },
      ],
      nextCursor: null,
      hasMore: false,
    });

    render(
      <MessageList
        workspaceId="ws-1"
        messages={[editedMessage]}
        hasMore={false}
        isLoading={false}
        isError={false}
        isLoadingOlder={false}
        currentUserId="user-author"
        myRole="member"
        isArchived={false}
        members={members}
        initialLastReadId={null}
        hasInitialUnread={false}
        onRetryLoad={vi.fn()}
        onLoadOlder={noopAsync}
        onRetrySend={noop}
        onDiscardPending={noop}
        onSaveEdit={noopAsync}
        onDeleteMessage={noopAsync}
        onToggleReaction={noop}
      />,
    );

    const editedBtn = screen.getByRole("button", { name: "(edited)" });
    fireEvent.click(editedBtn);

    await waitFor(() => {
      expect(listEditsSpy).toHaveBeenCalledWith("ws-1", "msg-edited-1", { limit: 20 });
    });

    expect(await screen.findByText("Edit history")).toBeInTheDocument();
    expect(screen.getByText("<script>alert('xss')</script> v2")).toBeInTheDocument();
    expect(screen.getByText("Initial v1")).toBeInTheDocument();
  });

  it("keeps (edited) non-clickable for other members while allowing workspace admins", async () => {
    const listEditsSpy = vi.spyOn(messagesApi, "listMessageEdits").mockResolvedValue({
      edits: [],
      nextCursor: null,
      hasMore: false,
    });

    const { rerender } = render(
      <MessageList
        workspaceId="ws-1"
        messages={[editedMessage]}
        hasMore={false}
        isLoading={false}
        isError={false}
        isLoadingOlder={false}
        currentUserId="user-peer"
        myRole="member"
        isArchived={false}
        members={members}
        initialLastReadId={null}
        hasInitialUnread={false}
        onRetryLoad={vi.fn()}
        onLoadOlder={noopAsync}
        onRetrySend={noop}
        onDiscardPending={noop}
        onSaveEdit={noopAsync}
        onDeleteMessage={noopAsync}
        onToggleReaction={noop}
      />,
    );

    expect(screen.queryByRole("button", { name: "(edited)" })).toBeNull();
    expect(screen.getByText("(edited)").tagName).toBe("SPAN");
    expect(listEditsSpy).not.toHaveBeenCalled();

    rerender(
      <MessageList
        workspaceId="ws-1"
        messages={[editedMessage]}
        hasMore={false}
        isLoading={false}
        isError={false}
        isLoadingOlder={false}
        currentUserId="user-admin"
        myRole="admin"
        isArchived={false}
        members={members}
        initialLastReadId={null}
        hasInitialUnread={false}
        onRetryLoad={vi.fn()}
        onLoadOlder={noopAsync}
        onRetrySend={noop}
        onDiscardPending={noop}
        onSaveEdit={noopAsync}
        onDeleteMessage={noopAsync}
        onToggleReaction={noop}
      />,
    );

    expect(screen.getByRole("button", { name: "(edited)" })).toBeInTheDocument();
  });
});
