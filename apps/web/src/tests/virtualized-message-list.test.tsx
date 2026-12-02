import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MessageList } from "../components/messages/message-list";
import type { CachedMessage } from "../lib/message-cache";
import type { WorkspaceMemberDto } from "../lib/workspace-api";

const noopAsync = async () => {};
const noop = () => {};

const members: WorkspaceMemberDto[] = [
  {
    id: "user-mod",
    displayName: "Marcus Vance",
    avatarUrl: null,
    role: "member",
    joinedAt: "2026-01-01T00:00:00.000Z",
    customRoles: [{ id: "role-mod", name: "Moderator", color: "#f59e0b" }],
  },
  {
    id: "user-priya",
    displayName: "Priya Nair",
    avatarUrl: null,
    role: "member",
    joinedAt: "2026-01-01T00:00:00.000Z",
    customRoles: [],
  },
];

function makeMessages(count: number, offset = 0): CachedMessage[] {
  return Array.from({ length: count }, (_, i) => {
    const num = offset + i + 1;
    const isMod = num % 2 === 1;
    return {
      id: `01900000-0000-7000-8000-${String(num).padStart(12, "0")}`,
      channelId: "chan-1",
      seq: num,
      authorId: isMod ? "user-mod" : "user-priya",
      author: { displayName: isMod ? "Marcus Vance" : "Priya Nair" },
      kind: "user",
      body: `Virtualized message #${num}`,
      createdAt: `2026-01-02T10:${String(num % 60).padStart(2, "0")}:00.000Z`,
      editedAt: null,
      deletedAt: null,
      reactions: [],
      mentions: [],
    };
  });
}

describe("Virtualized MessageList (@tanstack/react-virtual)", () => {
  it("a) renders virtualized items and dynamic measurement container structure", () => {
    const msgs = makeMessages(8);
    render(
      <MessageList
        workspaceId="ws-1"
        messages={msgs}
        hasMore={false}
        isLoading={false}
        isError={false}
        isLoadingOlder={false}
        currentUserId="user-priya"
        myRole="member"
        isArchived={false}
        members={members}
        initialLastReadId={null}
        hasInitialUnread={false}
        onRetryLoad={noop}
        onLoadOlder={noopAsync}
        onRetrySend={noop}
        onDiscardPending={noop}
        onSaveEdit={noopAsync}
        onDeleteMessage={noopAsync}
        onToggleReaction={noop}
      />,
    );

    const container = screen.getByTestId("virtualized-message-container");
    expect(container).toBeInTheDocument();
    expect(container.style.position).toBe("relative");

    const firstRow = container.querySelector('[data-index="0"]') as HTMLElement | null;
    expect(firstRow).not.toBeNull();
    expect(firstRow?.style.position).toBe("absolute");
    expect(firstRow?.style.transform).toContain("translateY(");
    expect(screen.getByText("Virtualized message #1")).toBeInTheDocument();
  });

  it("b) anchors scroll position when older messages are prepended", async () => {
    const initialMsgs = makeMessages(5, 10);
    let resolveLoad!: () => void;
    const onLoadOlder = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveLoad = resolve;
        }),
    );

    const { rerender } = render(
      <MessageList
        workspaceId="ws-1"
        messages={initialMsgs}
        hasMore={true}
        isLoading={false}
        isError={false}
        isLoadingOlder={false}
        currentUserId="user-priya"
        myRole="member"
        isArchived={false}
        members={members}
        initialLastReadId={null}
        hasInitialUnread={false}
        onRetryLoad={noop}
        onLoadOlder={onLoadOlder}
        onRetrySend={noop}
        onDiscardPending={noop}
        onSaveEdit={noopAsync}
        onDeleteMessage={noopAsync}
        onToggleReaction={noop}
      />,
    );

    const scrollContainer = screen.getByTestId("virtualized-message-container").parentElement!;
    let currentScrollHeight = 500;
    let currentScrollTop = 40;
    Object.defineProperty(scrollContainer, "scrollHeight", {
      configurable: true,
      get: () => currentScrollHeight,
    });
    Object.defineProperty(scrollContainer, "scrollTop", {
      configurable: true,
      get: () => currentScrollTop,
      set: (val: number) => {
        currentScrollTop = val;
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    expect(onLoadOlder).toHaveBeenCalledTimes(1);

    currentScrollHeight = 950;
    const prepended = [...makeMessages(5, 0), ...initialMsgs];
    resolveLoad();

    rerender(
      <MessageList
        workspaceId="ws-1"
        messages={prepended}
        hasMore={true}
        isLoading={false}
        isError={false}
        isLoadingOlder={false}
        currentUserId="user-priya"
        myRole="member"
        isArchived={false}
        members={members}
        initialLastReadId={null}
        hasInitialUnread={false}
        onRetryLoad={noop}
        onLoadOlder={onLoadOlder}
        onRetrySend={noop}
        onDiscardPending={noop}
        onSaveEdit={noopAsync}
        onDeleteMessage={noopAsync}
        onToggleReaction={noop}
      />,
    );

    // 950 - 500 + 40 = 490
    expect(currentScrollTop).toBe(490);
  });

  it("c) scrolls to unread divider on mount when unread messages exist", () => {
    const msgs = makeMessages(4);
    const scrollIntoViewMock = vi.fn();
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    try {
      render(
        <MessageList
          workspaceId="ws-1"
          messages={msgs}
          hasMore={false}
          isLoading={false}
          isError={false}
          isLoadingOlder={false}
          currentUserId="user-priya"
          myRole="member"
          isArchived={false}
          members={members}
          initialLastReadId={msgs[1]!.id}
          hasInitialUnread={true}
          onRetryLoad={noop}
          onLoadOlder={noopAsync}
          onRetrySend={noop}
          onDiscardPending={noop}
          onSaveEdit={noopAsync}
          onDeleteMessage={noopAsync}
          onToggleReaction={noop}
        />,
      );

      const divider = screen.getByRole("separator", { name: "New messages" });
      expect(divider).toHaveAttribute("data-unread-divider", "true");
      expect(scrollIntoViewMock).toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("d) keeps action toolbar, role pills, and undo-send items interactive inside virtual items", () => {
    const msgs = makeMessages(2);
    const heldMsg: CachedMessage = {
      id: "optimistic:held-1",
      channelId: "chan-1",
      authorId: "user-priya",
      clientMsgId: "held-1",
      author: { displayName: "Priya Nair" },
      kind: "user",
      body: "Held virtual message",
      createdAt: "2026-01-02T10:10:00.000Z",
      editedAt: null,
      deletedAt: null,
      reactions: [],
      mentions: [],
      optimisticStatus: "pending",
    };

    const onMarkUnread = vi.fn();
    const onUndoSend = vi.fn();

    render(
      <MessageList
        workspaceId="ws-1"
        messages={[...msgs, heldMsg]}
        hasMore={false}
        isLoading={false}
        isError={false}
        isLoadingOlder={false}
        currentUserId="user-priya"
        myRole="member"
        isArchived={false}
        members={members}
        initialLastReadId={null}
        hasInitialUnread={false}
        heldClientMsgIds={new Set(["held-1"])}
        onUndoSend={onUndoSend}
        onMarkUnread={onMarkUnread}
        onRetryLoad={noop}
        onLoadOlder={noopAsync}
        onRetrySend={noop}
        onDiscardPending={noop}
        onSaveEdit={noopAsync}
        onDeleteMessage={noopAsync}
        onToggleReaction={noop}
      />,
    );

    expect(screen.getByText(/Moderator/i)).toBeInTheDocument();

    const markUnreadButtons = screen.getAllByRole("button", { name: "Mark as unread" });
    fireEvent.click(markUnreadButtons[0]!);
    expect(onMarkUnread).toHaveBeenCalledWith(msgs[0]);

    const undoBtn = screen.getByRole("button", { name: "Undo" });
    fireEvent.click(undoBtn);
    expect(onUndoSend).toHaveBeenCalledWith("held-1");
  });
});
