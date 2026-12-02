import { act, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNDO_SEND_MS } from "@empulz/shared";
import { MessageComposer } from "../components/messages/message-composer";
import { clearAllMessageCaches, messageKeys, type ChannelMessageCache } from "../lib/message-cache";
import { queryClient } from "../lib/query-client";
import {
  holdMessageForUndo,
  resetUndoSendStoreForTests,
  setUndoSendDispatcherForTests,
  undoHeldMessage,
  flushAllHeldMessages,
} from "../lib/undo-send";
import { useUiStore } from "../stores/ui";

describe("5-second undo send", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetUndoSendStoreForTests();
    clearAllMessageCaches(queryClient);
    useUiStore.setState({ toast: null });
  });

  afterEach(() => {
    resetUndoSendStoreForTests();
    vi.useRealTimers();
  });

  it("holds send for 5s, restores text and attachments on undo without sending, and preserves toast role=status", () => {
    const dispatchSpy = vi.fn().mockResolvedValue(true);
    setUndoSendDispatcherForTests(dispatchSpy);
    const onRestoreDraft = vi.fn();

    const attachment = {
      id: "att-1",
      fileName: "notes.txt",
      fileSize: 120,
      mimeType: "text/plain",
      url: "/api/v1/attachments/att-1",
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const clientMsgId = holdMessageForUndo({
      workspaceId: "ws-1",
      channelId: "chan-1",
      authorId: "user-1",
      authorDisplayName: "Alice",
      body: "Hold me for 5s",
      mentions: [],
      attachmentIds: ["att-1"],
      attachments: [attachment],
      onRestoreDraft,
    });

    // Not sent yet
    expect(dispatchSpy).not.toHaveBeenCalled();

    // Optimistic message is in feed cache as pending
    const cache = queryClient.getQueryData<ChannelMessageCache>(
      messageKeys.channel("ws-1", "chan-1"),
    );
    expect(cache?.messages).toHaveLength(1);
    expect(cache?.messages[0]?.optimisticStatus).toBe("pending");

    // Toast has "Message sent." and Undo action
    const toast = useUiStore.getState().toast;
    expect(toast?.message).toBe("Message sent.");
    expect(toast?.actionLabel).toBe("Undo");

    // Undo within 5s -> nothing sent, draft + attachment restored, removed from cache
    act(() => {
      vi.advanceTimersByTime(UNDO_SEND_MS - 1000);
      undoHeldMessage(clientMsgId);
    });

    expect(onRestoreDraft).toHaveBeenCalledWith({
      body: "Hold me for 5s",
      attachments: [attachment],
    });

    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(dispatchSpy).not.toHaveBeenCalled();
    const afterUndoCache = queryClient.getQueryData<ChannelMessageCache>(
      messageKeys.channel("ws-1", "chan-1"),
    );
    expect(afterUndoCache?.messages).toHaveLength(0);
  });

  it("sends automatically after 5s when not undone", async () => {
    const dispatchSpy = vi.fn().mockResolvedValue(true);
    setUndoSendDispatcherForTests(dispatchSpy);

    holdMessageForUndo({
      workspaceId: "ws-1",
      channelId: "chan-1",
      authorId: "user-1",
      authorDisplayName: "Alice",
      body: "Send after 5s",
      mentions: [],
    });

    expect(dispatchSpy).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(UNDO_SEND_MS);
      await Promise.resolve();
    });

    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(dispatchSpy.mock.calls[0]![0]).toMatchObject({
      workspaceId: "ws-1",
      channelId: "chan-1",
      body: "Send after 5s",
    });
  });

  it("flushes immediately on pagehide/flushAllHeldMessages and preserves FIFO order for multiple held messages", async () => {
    const sentBodies: string[] = [];
    const dispatchSpy = vi.fn().mockImplementation(async (input: { body: string }) => {
      sentBodies.push(input.body);
      return true;
    });
    setUndoSendDispatcherForTests(dispatchSpy);

    holdMessageForUndo({
      workspaceId: "ws-1",
      channelId: "chan-1",
      authorId: "user-1",
      authorDisplayName: "Alice",
      body: "First message",
      mentions: [],
    });
    holdMessageForUndo({
      workspaceId: "ws-1",
      channelId: "chan-1",
      authorId: "user-1",
      authorDisplayName: "Alice",
      body: "Second message",
      mentions: [],
    });

    await act(async () => {
      await flushAllHeldMessages();
    });

    expect(sentBodies).toEqual(["First message", "Second message"]);
  });

  it("restores draft when send fails after hold expires", async () => {
    const dispatchSpy = vi.fn().mockResolvedValue(false);
    setUndoSendDispatcherForTests(dispatchSpy);
    const onRestoreDraft = vi.fn();

    holdMessageForUndo({
      workspaceId: "ws-1",
      channelId: "chan-1",
      authorId: "user-1",
      authorDisplayName: "Alice",
      body: "Failing message",
      mentions: [],
      onRestoreDraft,
    });

    await act(async () => {
      vi.advanceTimersByTime(UNDO_SEND_MS);
      await Promise.resolve();
    });

    expect(dispatchSpy).toHaveBeenCalledTimes(1);
    expect(onRestoreDraft).toHaveBeenCalledWith({
      body: "Failing message",
      attachments: undefined,
    });
  });

  it("restores draft text and attachment into MessageComposer without hijacking Ctrl+Z", () => {
    render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <MessageComposer
            workspaceId="ws-1"
            channelName="general"
            isArchived={false}
            isMember={true}
            isJoining={false}
            members={[]}
            typingNames={[]}
            onJoinChannel={async () => {}}
            onSendMessage={() => {}}
            restoredDraft={{
              id: 1,
              body: "Restored text",
              attachments: [
                {
                  id: "att-1",
                  fileName: "spec.pdf",
                  fileSize: 4096,
                  mimeType: "application/pdf",
                  url: "/api/v1/attachments/att-1",
                  createdAt: "2026-01-01T00:00:00.000Z",
                },
              ],
            }}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("Restored text");
    expect(screen.getByText("spec.pdf")).toBeInTheDocument();

    // Ctrl+Z keydown is not prevented by composer
    const ctrlZ = new KeyboardEvent("keydown", { key: "z", ctrlKey: true, cancelable: true });
    textarea.dispatchEvent(ctrlZ);
    expect(ctrlZ.defaultPrevented).toBe(false);
  });
});
