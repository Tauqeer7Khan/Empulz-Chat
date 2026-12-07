import { UNDO_SEND_MS } from "@empulz/shared";
import { create } from "zustand";
import {
  addOptimisticMessage,
  discardOptimisticMessage,
  messageKeys,
  type AttachmentDto,
  type ChannelMessageCache,
} from "./message-cache";
import { enqueueOutboxMessage, type EnqueueOutboxInput } from "./outbox";
import { queryClient } from "./query-client";
import { useUiStore } from "../stores/ui";

export interface HeldDraftPayload {
  body: string;
  attachments?: AttachmentDto[];
}

export interface HeldUndoMessage {
  clientMsgId: string;
  workspaceId: string;
  channelId: string;
  authorId: string;
  authorDisplayName: string;
  body: string;
  mentions: string[];
  attachmentIds?: string[];
  attachments?: AttachmentDto[];
  createdAt: string;
  ephemeralTtlSeconds?: 60 | 3600 | 86400 | 604800;
  isOneTimeView?: boolean;
  onRestoreDraft?: (draft: HeldDraftPayload) => void;
}

export interface UndoSendState {
  items: HeldUndoMessage[];
}

export const useUndoSendStore = create<UndoSendState>(() => ({
  items: [],
}));

const holdTimers = new Map<string, ReturnType<typeof setTimeout>>();
const channelFlushChains = new Map<string, Promise<void>>();

export type DispatchHeldMessageFn = (input: EnqueueOutboxInput) => Promise<boolean>;

let activeDispatcher: DispatchHeldMessageFn = enqueueOutboxMessage;
let activeHoldDelayMs: number = UNDO_SEND_MS;

export function setUndoSendDispatcherForTests(fn: DispatchHeldMessageFn): void {
  activeDispatcher = fn;
}

export function setUndoSendDelayMsForTests(ms: number): void {
  activeHoldDelayMs = ms;
}

export function resetUndoSendStoreForTests(): void {
  for (const timer of holdTimers.values()) {
    clearTimeout(timer);
  }
  holdTimers.clear();
  channelFlushChains.clear();
  activeDispatcher = enqueueOutboxMessage;
  activeHoldDelayMs = UNDO_SEND_MS;
  useUndoSendStore.setState({ items: [] });
}

function channelKey(workspaceId: string, channelId: string): string {
  return `${workspaceId}:${channelId}`;
}

async function dispatchSequentially(item: HeldUndoMessage, keepalive = false): Promise<void> {
  const key = channelKey(item.workspaceId, item.channelId);
  const prev = channelFlushChains.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      const ok = await activeDispatcher({
        clientMsgId: item.clientMsgId,
        workspaceId: item.workspaceId,
        channelId: item.channelId,
        authorId: item.authorId,
        authorDisplayName: item.authorDisplayName,
        body: item.body,
        mentions: item.mentions,
        attachmentIds: item.attachmentIds,
        attachments: item.attachments,
        createdAt: item.createdAt,
        ...(item.ephemeralTtlSeconds ? { ephemeralTtlSeconds: item.ephemeralTtlSeconds } : {}),
        ...(item.isOneTimeView ? { isOneTimeView: true } : {}),
        ...(keepalive ? { keepalive: true } : {}),
      });
      if (!ok) {
        item.onRestoreDraft?.({
          body: item.body,
          attachments: item.attachments,
        });
      }
    });
  channelFlushChains.set(key, next);
  await next;
}

function removeHeldItem(clientMsgId: string): HeldUndoMessage | null {
  const timer = holdTimers.get(clientMsgId);
  if (timer) {
    clearTimeout(timer);
    holdTimers.delete(clientMsgId);
  }
  const existing = useUndoSendStore.getState().items.find((i) => i.clientMsgId === clientMsgId);
  if (!existing) {
    return null;
  }
  useUndoSendStore.setState((s) => ({
    items: s.items.filter((i) => i.clientMsgId !== clientMsgId),
  }));
  return existing;
}

/**
 * Holds a newly sent message in client memory for `UNDO_SEND_MS` (5000ms) before
 * dispatching it to the server via the outbox. Preserves FIFO order per channel.
 */
export function holdMessageForUndo(input: {
  workspaceId: string;
  channelId: string;
  authorId: string;
  authorDisplayName: string;
  body: string;
  mentions: string[];
  attachmentIds?: string[];
  attachments?: AttachmentDto[];
  ephemeralTtlSeconds?: 60 | 3600 | 86400 | 604800;
  isOneTimeView?: boolean;
  onRestoreDraft?: (draft: HeldDraftPayload) => void;
}): string {
  const clientMsgId = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  const item: HeldUndoMessage = {
    clientMsgId,
    workspaceId: input.workspaceId,
    channelId: input.channelId,
    authorId: input.authorId,
    authorDisplayName: input.authorDisplayName,
    body: input.body,
    mentions: input.mentions,
    attachmentIds: input.attachmentIds,
    attachments: input.attachments,
    createdAt,
    ...(input.ephemeralTtlSeconds ? { ephemeralTtlSeconds: input.ephemeralTtlSeconds } : {}),
    ...(input.isOneTimeView ? { isOneTimeView: true } : {}),
    onRestoreDraft: input.onRestoreDraft,
  };

  useUndoSendStore.setState((s) => ({
    items: [...s.items, item],
  }));

  queryClient.setQueryData<ChannelMessageCache>(
    messageKeys.channel(input.workspaceId, input.channelId),
    (prev) =>
      addOptimisticMessage(prev, {
        clientMsgId,
        channelId: input.channelId,
        authorId: input.authorId,
        authorDisplayName: input.authorDisplayName,
        body: input.body,
        mentions: input.mentions,
        attachmentIds: input.attachmentIds,
        attachments: input.attachments,
        createdAt,
      }),
  );

  const timer = setTimeout(() => {
    void flushHeldMessage(clientMsgId);
  }, activeHoldDelayMs);
  holdTimers.set(clientMsgId, timer);

  useUiStore.getState().showToast("Message sent.", "info", {
    label: "Undo",
    onAction: () => {
      undoHeldMessage(clientMsgId);
    },
  });

  return clientMsgId;
}

/**
 * Cancels a held message before it is sent, removes it from the optimistic feed,
 * and restores the text and attachment references back into the composer.
 */
export function undoHeldMessage(clientMsgId: string): boolean {
  const item = removeHeldItem(clientMsgId);
  if (!item) {
    return false;
  }

  queryClient.setQueryData<ChannelMessageCache>(
    messageKeys.channel(item.workspaceId, item.channelId),
    (prev) => discardOptimisticMessage(prev, clientMsgId),
  );

  const toast = useUiStore.getState().toast;
  if (toast?.message === "Message sent.") {
    useUiStore.getState().dismissToast();
  }

  item.onRestoreDraft?.({
    body: item.body,
    attachments: item.attachments,
  });
  return true;
}

/** Immediately flushes a single held message (and any earlier held items in the same channel). */
export async function flushHeldMessage(clientMsgId: string): Promise<void> {
  const target = useUndoSendStore.getState().items.find((i) => i.clientMsgId === clientMsgId);
  if (!target) return;

  // Flush all held items in that channel up to and including `clientMsgId` in FIFO order
  const sameChannel = useUndoSendStore
    .getState()
    .items.filter((i) => i.workspaceId === target.workspaceId && i.channelId === target.channelId);
  const idx = sameChannel.findIndex((i) => i.clientMsgId === clientMsgId);
  const toFlush = idx >= 0 ? sameChannel.slice(0, idx + 1) : [target];

  for (const item of toFlush) {
    const removed = removeHeldItem(item.clientMsgId);
    if (removed) {
      await dispatchSequentially(removed);
    }
  }
}

/** Immediately flushes all held messages for a workspace (or all workspaces when omitted). */
export async function flushAllHeldMessages(
  workspaceId?: string,
  options?: { keepalive?: boolean },
): Promise<void> {
  const snapshot = useUndoSendStore
    .getState()
    .items.filter((i) => !workspaceId || i.workspaceId === workspaceId);

  for (const item of snapshot) {
    const removed = removeHeldItem(item.clientMsgId);
    if (removed) {
      await dispatchSequentially(removed, options?.keepalive ?? false);
    }
  }
}
