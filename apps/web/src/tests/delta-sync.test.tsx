import { describe, expect, it, vi } from "vitest";
import {
  applyServerEvent,
  mergePage,
  type ChannelEventDto,
  type ChannelMessageCache,
  type MessageDto,
} from "../lib/message-cache";
import { catchUpChannelMessages } from "../lib/messages-api";

function makeMessage(id: string, seq: number, body: string): MessageDto {
  return {
    id,
    channelId: "ch-1",
    seq,
    authorId: "user-1",
    author: { displayName: "Alice" },
    kind: "user",
    body,
    createdAt: "2026-01-02T10:00:00.000Z",
    editedAt: null,
    deletedAt: null,
    reactions: [],
    mentions: [],
  };
}

describe("Delta-Sync catch-up via seq", () => {
  it("a) reconnect with delta <= 100 fetches events and applies edits/deletes/new messages/reactions/pins without full refetch", async () => {
    const initial: ChannelMessageCache = mergePage(
      undefined,
      [
        makeMessage("01900000-0000-7000-8000-000000000001", 1, "First message"),
        makeMessage("01900000-0000-7000-8000-000000000002", 2, "Second message"),
      ],
      { hasMore: false },
    );
    expect(initial.lastSeenSeq).toBe(2);

    const events: ChannelEventDto[] = [
      {
        id: "ev-3",
        workspaceId: "ws-1",
        channelId: "ch-1",
        seq: 3,
        type: "message.edited",
        messageId: "01900000-0000-7000-8000-000000000001",
        actorUserId: "user-1",
        payload: { body: "First message (edited)" },
        createdAt: "2026-01-02T10:01:00.000Z",
      },
      {
        id: "ev-4",
        workspaceId: "ws-1",
        channelId: "ch-1",
        seq: 4,
        type: "message.deleted",
        messageId: "01900000-0000-7000-8000-000000000002",
        actorUserId: "user-1",
        payload: {},
        createdAt: "2026-01-02T10:02:00.000Z",
      },
      {
        id: "ev-5",
        workspaceId: "ws-1",
        channelId: "ch-1",
        seq: 5,
        type: "message.created",
        messageId: "01900000-0000-7000-8000-000000000003",
        actorUserId: "user-2",
        payload: {
          message: makeMessage("01900000-0000-7000-8000-000000000003", 5, "Third message"),
        },
        createdAt: "2026-01-02T10:03:00.000Z",
      },
      {
        id: "ev-6",
        workspaceId: "ws-1",
        channelId: "ch-1",
        seq: 6,
        type: "reaction.added",
        messageId: "01900000-0000-7000-8000-000000000003",
        actorUserId: "user-1",
        payload: { emoji: "🚀" },
        createdAt: "2026-01-02T10:04:00.000Z",
      },
      {
        id: "ev-7",
        workspaceId: "ws-1",
        channelId: "ch-1",
        seq: 7,
        type: "pin.changed",
        messageId: "01900000-0000-7000-8000-000000000003",
        actorUserId: "user-1",
        payload: { pinned: true },
        createdAt: "2026-01-02T10:05:00.000Z",
      },
    ];

    const listMessagesMock = vi.fn();
    const listEventsMock = vi.fn().mockResolvedValue({
      events,
      nextAfterSeq: 7,
      hasMore: false,
    });

    const next = await catchUpChannelMessages(
      initial,
      "ws-1",
      "ch-1",
      listMessagesMock,
      listEventsMock,
      "user-1",
    );

    expect(listEventsMock).toHaveBeenCalledWith("ws-1", "ch-1", { afterSeq: 2, limit: 100 });
    expect(listMessagesMock).not.toHaveBeenCalled();
    expect(next.lastSeenSeq).toBe(7);
    expect(next.messages).toHaveLength(3);
    expect(next.messages[0]!.body).toBe("First message (edited)");
    expect(next.messages[1]!.deletedAt).toBe("2026-01-02T10:02:00.000Z");
    expect(next.messages[2]!.body).toBe("Third message");
    expect(next.messages[2]!.reactions).toEqual([{ emoji: "🚀", count: 1, reactedByMe: true }]);
    expect(next.messages[2]!.pinnedAt).toBe("2026-01-02T10:05:00.000Z");
  });

  it("b) reconnect with gap > 100 (hasMore=true) triggers full refetch fallback", async () => {
    const initial: ChannelMessageCache = mergePage(
      undefined,
      [makeMessage("01900000-0000-7000-8000-000000000001", 1, "Stale message")],
      { hasMore: false },
    );

    const freshMsg = makeMessage("01900000-0000-7000-8000-000000000150", 150, "Fresh message");
    const listMessagesMock = vi.fn().mockResolvedValue({
      messages: [freshMsg],
      hasMore: true,
    });
    const listEventsMock = vi.fn().mockResolvedValue({
      events: [],
      nextAfterSeq: 101,
      hasMore: true,
    });

    const next = await catchUpChannelMessages(
      initial,
      "ws-1",
      "ch-1",
      listMessagesMock,
      listEventsMock,
      "user-1",
    );

    expect(listEventsMock).toHaveBeenCalledWith("ws-1", "ch-1", { afterSeq: 1, limit: 100 });
    expect(listMessagesMock).toHaveBeenCalledWith("ws-1", "ch-1", { limit: 50 });
    expect(next.messages.map((m) => m.id)).toEqual(["01900000-0000-7000-8000-000000000150"]);
    expect(next.lastSeenSeq).toBe(150);
    expect(next.hasMore).toBe(true);
  });

  it("c) live WS events update lastSeenSeq in real time", () => {
    const initial: ChannelMessageCache = mergePage(
      undefined,
      [makeMessage("01900000-0000-7000-8000-000000000001", 10, "Initial")],
      { hasMore: false },
    );
    expect(initial.lastSeenSeq).toBe(10);

    const afterCreate = applyServerEvent(
      initial,
      {
        type: "message.created",
        seq: 11,
        data: makeMessage("01900000-0000-7000-8000-000000000002", 11, "Live message"),
      },
      "user-1",
    );
    expect(afterCreate.lastSeenSeq).toBe(11);

    const afterReaction = applyServerEvent(
      afterCreate,
      {
        type: "reaction.added",
        seq: 12,
        data: {
          messageId: "01900000-0000-7000-8000-000000000002",
          userId: "user-2",
          emoji: "👍",
        },
      },
      "user-1",
    );
    expect(afterReaction.lastSeenSeq).toBe(12);
  });
});
