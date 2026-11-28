import { describe, it, expect, vi } from "vitest";
import {
  addOptimisticMessage,
  applyServerEvent,
  discardOptimisticMessage,
  markOptimisticFailed,
  mergePage,
  resolveOptimisticMessage,
  toggleOptimisticReaction,
  type MessageDto,
} from "../lib/message-cache";
import { catchUpChannelMessages, type MessagesPageResponse } from "../lib/messages-api";

function makeMsg(overrides: Partial<MessageDto> = {}): MessageDto {
  return {
    id: "01936b8e-7c00-7000-8000-000000000001",
    channelId: "ch-1",
    authorId: "u-1",
    author: { displayName: "Alice" },
    kind: "user",
    body: "Hello world",
    createdAt: "2026-11-28T10:00:00.000Z",
    editedAt: null,
    deletedAt: null,
    reactions: [],
    mentions: [],
    ...overrides,
  };
}

describe("message-cache reducer & catch-up", () => {
  it("merges pages ascending by UUIDv7 id and dedupes duplicates", () => {
    const m2 = makeMsg({ id: "01936b8e-7c00-7000-8000-000000000002", body: "Second" });
    const m1 = makeMsg({ id: "01936b8e-7c00-7000-8000-000000000001", body: "First" });
    const m3 = makeMsg({ id: "01936b8e-7c00-7000-8000-000000000003", body: "Third" });

    const s1 = mergePage(undefined, [m2, m1], { hasMore: true });
    expect(s1.messages.map((m) => m.id)).toEqual([m1.id, m2.id]);
    expect(s1.hasMore).toBe(true);

    const m2Edited = { ...m2, body: "Second edited", editedAt: "2026-11-28T10:01:00.000Z" };
    const s2 = mergePage(s1, [m3, m2Edited], { hasMore: false });
    expect(s2.messages.map((m) => m.id)).toEqual([m1.id, m2.id, m3.id]);
    expect(s2.messages[1]?.body).toBe("Second edited");
    expect(s2.hasMore).toBe(false);
  });

  it("handles optimistic add -> fail (preserving clientMsgId) -> retry -> resolve and discard", () => {
    const clientMsgId = "client-uuid-123";
    const s1 = addOptimisticMessage(undefined, {
      clientMsgId,
      channelId: "ch-1",
      authorId: "u-1",
      authorDisplayName: "Alice",
      body: "Optimistic body",
      mentions: ["u-2"],
    });
    expect(s1.messages[0]?.optimisticStatus).toBe("pending");
    expect(s1.messages[0]?.clientMsgId).toBe(clientMsgId);

    const s2 = markOptimisticFailed(s1, clientMsgId, {
      errorMessage: "Slow down — retry in 5s",
      retryAfterSeconds: 5,
    });
    expect(s2.messages[0]?.optimisticStatus).toBe("failed");
    expect(s2.messages[0]?.clientMsgId).toBe(clientMsgId);
    expect(s2.messages[0]?.retryAfterSeconds).toBe(5);

    const confirmed = makeMsg({
      id: "01936b8e-7c00-7000-8000-000000000010",
      clientMsgId,
      body: "Optimistic body",
    });
    const s3 = resolveOptimisticMessage(s2, clientMsgId, confirmed);
    expect(s3.messages).toHaveLength(1);
    expect(s3.messages[0]?.id).toBe(confirmed.id);
    expect(s3.messages[0]?.optimisticStatus).toBeUndefined();

    // Discard failed item
    const sFail = markOptimisticFailed(
      addOptimisticMessage(undefined, {
        clientMsgId: "client-discard",
        channelId: "ch-1",
        authorId: "u-1",
        authorDisplayName: "Alice",
        body: "Will discard",
      }),
      "client-discard",
      { errorMessage: "Network error" },
    );
    expect(discardOptimisticMessage(sFail, "client-discard").messages).toHaveLength(0);
  });

  it("suppresses own-author WS message.created while pending, allows multi-tab own echo when not pending, and dedupes WS-before-POST", () => {
    const sPending = addOptimisticMessage(undefined, {
      clientMsgId: "c-pending",
      channelId: "ch-1",
      authorId: "u-1",
      authorDisplayName: "Alice",
      body: "Hello",
    });

    const serverMsg = makeMsg({ id: "01936b8e-7c00-7000-8000-000000000099", authorId: "u-1" });

    // Ignored while pending send exists for u-1
    const afterOwnEcho = applyServerEvent(
      sPending,
      { type: "message.created", data: serverMsg },
      "u-1",
    );
    expect(afterOwnEcho.messages).toHaveLength(1);
    expect(afterOwnEcho.messages[0]?.optimisticStatus).toBe("pending");

    // Different author IS inserted even while u-1 has pending send
    const otherMsg = makeMsg({
      id: "01936b8e-7c00-7000-8000-000000000098",
      authorId: "u-2",
      author: { displayName: "Bob" },
    });
    const afterOther = applyServerEvent(
      afterOwnEcho,
      { type: "message.created", data: otherMsg },
      "u-1",
    );
    expect(afterOther.messages.map((m) => m.id)).toContain(otherMsg.id);

    // Multi-tab: when NO pending send exists, own-author event from another tab IS inserted
    const otherTabMsg = makeMsg({
      id: "01936b8e-7c00-7000-8000-000000000105",
      authorId: "u-1",
      body: "From phone",
    });
    const afterMultiTab = applyServerEvent(
      mergePage(undefined, [otherMsg]),
      { type: "message.created", data: otherTabMsg },
      "u-1",
    );
    expect(afterMultiTab.messages.map((m) => m.id)).toEqual([otherMsg.id, otherTabMsg.id]);

    // WS-before-POST dedupe: when resolved via POST with same id, only 1 row remains
    const resolved = resolveOptimisticMessage(afterMultiTab, "unknown-client", otherTabMsg);
    expect(resolved.messages.filter((m) => m.id === otherTabMsg.id)).toHaveLength(1);
  });

  it("applies edit, delete, and idempotent reactions events", () => {
    const baseMsg = makeMsg({ id: "01936b8e-7c00-7000-8000-000000000010" });
    let state = mergePage(undefined, [baseMsg]);

    state = applyServerEvent(
      state,
      {
        type: "message.updated",
        data: { id: baseMsg.id, body: "Edited body", editedAt: "2026-11-28T10:05:00.000Z" },
      },
      "u-1",
    );
    expect(state.messages[0]?.body).toBe("Edited body");
    expect(state.messages[0]?.editedAt).toBe("2026-11-28T10:05:00.000Z");

    // Optimistic reaction + matching WS echo does not double count
    state = toggleOptimisticReaction(state, baseMsg.id, "👍", true);
    state = applyServerEvent(
      state,
      { type: "reaction.added", data: { messageId: baseMsg.id, userId: "u-1", emoji: "👍" } },
      "u-1",
    );
    expect(state.messages[0]?.reactions).toEqual([{ emoji: "👍", count: 1, reactedByMe: true }]);

    // Another user reacts -> count becomes 2
    state = applyServerEvent(
      state,
      { type: "reaction.added", data: { messageId: baseMsg.id, userId: "u-2", emoji: "👍" } },
      "u-1",
    );
    expect(state.messages[0]?.reactions).toEqual([{ emoji: "👍", count: 2, reactedByMe: true }]);

    // Message delete clears body & reactions
    state = applyServerEvent(
      state,
      {
        type: "message.deleted",
        data: { id: baseMsg.id, deletedAt: "2026-11-28T10:06:00.000Z" },
      },
      "u-1",
    );
    expect(state.messages[0]?.deletedAt).toBe("2026-11-28T10:06:00.000Z");
    expect(state.messages[0]?.body).toBe("");
    expect(state.messages[0]?.reactions).toEqual([]);
  });

  it("catchUpChannelMessages fetches after=<lastKnownId>, merges latest page, and resets cache if gap exceeds 5 pages", async () => {
    const m1 = makeMsg({ id: "01936b8e-7c00-7000-8000-000000000001", body: "Initial" });
    const m2 = makeMsg({ id: "01936b8e-7c00-7000-8000-000000000002", body: "Newer" });
    const m1Edited = { ...m1, body: "Initial edited", editedAt: "2026-11-28T10:02:00.000Z" };

    type FetchPageFn = (
      w: string,
      c: string,
      params?: { before?: string; after?: string; limit?: number },
    ) => Promise<MessagesPageResponse>;

    const fetcher1 = vi.fn<FetchPageFn>(async (_w, _c, params) => {
      if (params?.after) {
        return { messages: [m2], hasMore: false };
      }
      return { messages: [m1Edited, m2], hasMore: false };
    });

    const initialCache = mergePage(undefined, [m1], { hasMore: false });
    const caughtUp = await catchUpChannelMessages(initialCache, "ws-1", "ch-1", fetcher1);
    expect(fetcher1).toHaveBeenNthCalledWith(1, "ws-1", "ch-1", { after: m1.id, limit: 50 });
    expect(fetcher1).toHaveBeenNthCalledWith(2, "ws-1", "ch-1", { limit: 50 });
    expect(caughtUp.messages.map((m) => m.body)).toEqual(["Initial edited", "Newer"]);

    // Gap > 5 pages -> resets to fresh latest page
    const latestOnly = makeMsg({ id: "01936b8e-7c00-7000-8000-000000000999", body: "Latest" });
    let afterCallNum = 0;
    const fetcherLargeGap = vi.fn<FetchPageFn>(async (_w, _c, params) => {
      if (params?.after) {
        afterCallNum += 1;
        return {
          messages: [
            makeMsg({
              id: `01936b8e-7c00-7000-8000-00000000010${afterCallNum}`,
            }),
          ],
          hasMore: true,
        };
      }
      return { messages: [latestOnly], hasMore: true };
    });

    const afterReset = await catchUpChannelMessages(initialCache, "ws-1", "ch-1", fetcherLargeGap);
    // 5 after calls + 1 latest call = 6 calls
    expect(fetcherLargeGap).toHaveBeenCalledTimes(6);
    expect(afterReset.messages.map((m) => m.id)).toEqual([latestOnly.id]);
    expect(afterReset.hasMore).toBe(true);
  });
});
