import { create } from "zustand";
import { ApiError } from "./api-client";
import {
  addOptimisticMessage,
  discardOptimisticMessage,
  markOptimisticFailed,
  messageKeys,
  resolveOptimisticMessage,
  type AttachmentDto,
  type ChannelMessageCache,
  type MessageDto,
} from "./message-cache";
import { postMessage } from "./messages-api";
import { useNetworkStore } from "./network";
import { queryClient } from "./query-client";

export type OutboxItemStatus = "sending" | "failed" | "sent";

export interface OutboxItem {
  clientMsgId: string;
  workspaceId: string;
  channelId: string;
  authorId: string;
  authorDisplayName: string;
  body: string;
  mentions: string[];
  attachmentIds: string[];
  attachments: AttachmentDto[];
  createdAt: string;
  ephemeralTtlSeconds?: 60 | 3600 | 86400 | 604800;
  isOneTimeView?: boolean;
  status: OutboxItemStatus;
  retryable: boolean;
  errorMessage?: string;
  retryAfterSeconds?: number;
}

export interface EnqueueOutboxInput {
  clientMsgId?: string;
  workspaceId: string;
  channelId: string;
  authorId: string;
  authorDisplayName: string;
  body: string;
  mentions?: string[];
  attachmentIds?: string[];
  attachments?: AttachmentDto[];
  createdAt?: string;
  ephemeralTtlSeconds?: 60 | 3600 | 86400 | 604800;
  isOneTimeView?: boolean;
  keepalive?: boolean;
}

export type OutboxSenderFn = (
  workspaceId: string,
  channelId: string,
  input: {
    clientMsgId: string;
    body: string;
    mentions?: string[];
    attachmentIds?: string[];
    ephemeralTtlSeconds?: 60 | 3600 | 86400 | 604800;
    isOneTimeView?: boolean;
    keepalive?: boolean;
  },
) => Promise<MessageDto>;

export interface OutboxState {
  items: OutboxItem[];
  isDraining: boolean;
}

const MAX_RETAINED_SENT_ITEMS = 50;

export const useOutboxStore = create<OutboxState>(() => ({
  items: [],
  isDraining: false,
}));

export function isRetryableSendError(err: unknown, isOnline: boolean): boolean {
  if (!isOnline) {
    return true;
  }
  if (err instanceof ApiError) {
    return err.statusCode === 0 || err.statusCode >= 500;
  }
  return true;
}

function formatSendError(
  err: unknown,
  offline: boolean,
): {
  errorMessage: string;
  retryAfterSeconds?: number;
} {
  if (offline) {
    return { errorMessage: "Offline — queued for retry" };
  }
  if (err instanceof ApiError && err.statusCode === 429) {
    return {
      retryAfterSeconds: err.retryAfter,
      errorMessage: err.retryAfter ? `Slow down — retry in ${err.retryAfter}s` : "Slow down",
    };
  }
  if (err instanceof Error && err.message) {
    return { errorMessage: err.message };
  }
  return { errorMessage: "Failed to send" };
}

function pruneSentItems(items: OutboxItem[]): OutboxItem[] {
  const sentCount = items.filter((i) => i.status === "sent").length;
  if (sentCount <= MAX_RETAINED_SENT_ITEMS) {
    return items;
  }
  let toDrop = sentCount - MAX_RETAINED_SENT_ITEMS;
  return items.filter((item) => {
    if (item.status === "sent" && toDrop > 0) {
      toDrop -= 1;
      return false;
    }
    return true;
  });
}

function syncPendingToCache(item: OutboxItem): void {
  const key = messageKeys.channel(item.workspaceId, item.channelId);
  queryClient.setQueryData<ChannelMessageCache>(key, (prev) =>
    addOptimisticMessage(prev, {
      clientMsgId: item.clientMsgId,
      channelId: item.channelId,
      authorId: item.authorId,
      authorDisplayName: item.authorDisplayName,
      body: item.body,
      mentions: item.mentions,
      attachmentIds: item.attachmentIds,
      attachments: item.attachments,
      createdAt: item.createdAt,
    }),
  );
}

function syncFailedToCache(
  item: OutboxItem,
  errorInfo: { errorMessage: string; retryAfterSeconds?: number },
): void {
  const key = messageKeys.channel(item.workspaceId, item.channelId);
  queryClient.setQueryData<ChannelMessageCache>(key, (prev) =>
    markOptimisticFailed(prev, item.clientMsgId, errorInfo),
  );
}

function syncResolvedToCache(item: OutboxItem, serverMessage: MessageDto): void {
  const key = messageKeys.channel(item.workspaceId, item.channelId);
  queryClient.setQueryData<ChannelMessageCache>(key, (prev) =>
    resolveOptimisticMessage(prev, item.clientMsgId, serverMessage),
  );
}

async function attemptSend(
  clientMsgId: string,
  sender: OutboxSenderFn = postMessage,
  keepalive = false,
): Promise<boolean> {
  const currentItem = useOutboxStore.getState().items.find((i) => i.clientMsgId === clientMsgId);
  if (!currentItem) {
    return false;
  }

  if (!useNetworkStore.getState().isOnline) {
    const errorInfo = formatSendError(null, true);
    useOutboxStore.setState((s) => ({
      items: s.items.map((item) =>
        item.clientMsgId === clientMsgId
          ? {
              ...item,
              status: "failed",
              retryable: true,
              errorMessage: errorInfo.errorMessage,
              retryAfterSeconds: undefined,
            }
          : item,
      ),
    }));
    syncFailedToCache(currentItem, errorInfo);
    return false;
  }

  try {
    const serverMessage = await sender(currentItem.workspaceId, currentItem.channelId, {
      clientMsgId: currentItem.clientMsgId,
      body: currentItem.body,
      mentions: currentItem.mentions,
      attachmentIds: currentItem.attachmentIds,
      ...(currentItem.ephemeralTtlSeconds
        ? { ephemeralTtlSeconds: currentItem.ephemeralTtlSeconds }
        : {}),
      ...(currentItem.isOneTimeView ? { isOneTimeView: true } : {}),
      ...(keepalive ? { keepalive: true } : {}),
    });

    useOutboxStore.setState((s) => ({
      items: pruneSentItems(
        s.items.map((item) =>
          item.clientMsgId === clientMsgId
            ? {
                ...item,
                status: "sent",
                retryable: false,
                errorMessage: undefined,
                retryAfterSeconds: undefined,
              }
            : item,
        ),
      ),
    }));
    syncResolvedToCache(currentItem, serverMessage);
    return true;
  } catch (err) {
    const isOnline = useNetworkStore.getState().isOnline;
    const retryable = isRetryableSendError(err, isOnline);
    const errorInfo = formatSendError(err, !isOnline);

    useOutboxStore.setState((s) => ({
      items: s.items.map((item) =>
        item.clientMsgId === clientMsgId
          ? {
              ...item,
              status: "failed",
              retryable,
              errorMessage: errorInfo.errorMessage,
              retryAfterSeconds: errorInfo.retryAfterSeconds,
            }
          : item,
      ),
    }));
    syncFailedToCache(currentItem, errorInfo);
    return false;
  }
}

export async function enqueueOutboxMessage(
  input: EnqueueOutboxInput,
  sender: OutboxSenderFn = postMessage,
): Promise<boolean> {
  const clientMsgId = input.clientMsgId ?? crypto.randomUUID();
  const existing = useOutboxStore.getState().items.find((i) => i.clientMsgId === clientMsgId);
  if (existing && (existing.status === "sending" || existing.status === "sent")) {
    return existing.status === "sent";
  }

  const item: OutboxItem = {
    clientMsgId,
    workspaceId: input.workspaceId,
    channelId: input.channelId,
    authorId: input.authorId,
    authorDisplayName: input.authorDisplayName,
    body: input.body,
    mentions: input.mentions ?? [],
    attachmentIds: input.attachmentIds ?? [],
    attachments: input.attachments ?? [],
    createdAt: input.createdAt ?? new Date().toISOString(),
    ...(input.ephemeralTtlSeconds ? { ephemeralTtlSeconds: input.ephemeralTtlSeconds } : {}),
    ...(input.isOneTimeView ? { isOneTimeView: true } : {}),
    status: "sending",
    retryable: true,
  };

  useOutboxStore.setState((s) => ({
    items: [...s.items.filter((i) => i.clientMsgId !== clientMsgId), item],
  }));
  syncPendingToCache(item);

  return attemptSend(clientMsgId, sender);
}

export async function retryOutboxItem(
  clientMsgId: string,
  sender: OutboxSenderFn = postMessage,
  fallbackInput?: EnqueueOutboxInput,
): Promise<boolean> {
  const existing = useOutboxStore.getState().items.find((i) => i.clientMsgId === clientMsgId);
  if (!existing) {
    if (fallbackInput) {
      return enqueueOutboxMessage({ ...fallbackInput, clientMsgId }, sender);
    }
    return false;
  }

  const pendingItem: OutboxItem = {
    ...existing,
    status: "sending",
    errorMessage: undefined,
    retryAfterSeconds: undefined,
  };
  useOutboxStore.setState((s) => ({
    items: s.items.map((item) => (item.clientMsgId === clientMsgId ? pendingItem : item)),
  }));
  syncPendingToCache(pendingItem);

  return attemptSend(clientMsgId, sender);
}

export function discardOutboxItem(
  clientMsgId: string,
  workspaceId?: string,
  channelId?: string,
): void {
  const existing = useOutboxStore.getState().items.find((i) => i.clientMsgId === clientMsgId);
  useOutboxStore.setState((s) => ({
    items: s.items.filter((i) => i.clientMsgId !== clientMsgId),
  }));

  const targetWs = existing?.workspaceId ?? workspaceId;
  const targetCh = existing?.channelId ?? channelId;
  if (targetWs && targetCh) {
    queryClient.setQueryData<ChannelMessageCache>(messageKeys.channel(targetWs, targetCh), (prev) =>
      discardOptimisticMessage(prev, clientMsgId),
    );
  }
}

let activeDrainPromise: Promise<void> | null = null;
let drainPendingRerun = false;
let drainGeneration = 0;

/**
 * Sequentially drains all retryable failed outbox messages in FIFO order.
 */
export async function drainOutbox(sender: OutboxSenderFn = postMessage): Promise<void> {
  if (!useNetworkStore.getState().isOnline) {
    return;
  }

  const hasRetryable = useOutboxStore
    .getState()
    .items.some((i) => i.status === "failed" && i.retryable);
  if (!hasRetryable && !activeDrainPromise) {
    return;
  }

  if (activeDrainPromise) {
    drainPendingRerun = true;
    return activeDrainPromise;
  }

  const myGeneration = ++drainGeneration;
  activeDrainPromise = (async () => {
    // Yield a microtask so `activeDrainPromise` is assigned before `finally` runs.
    await Promise.resolve();
    useOutboxStore.setState({ isDraining: true });
    try {
      do {
        drainPendingRerun = false;
        while (useNetworkStore.getState().isOnline) {
          const nextItem = useOutboxStore
            .getState()
            .items.find((i) => i.status === "failed" && i.retryable);
          if (!nextItem) {
            break;
          }
          const ok = await retryOutboxItem(nextItem.clientMsgId, sender);
          if (!ok) {
            // Stop draining if still offline/failing transiently to preserve strict FIFO ordering.
            break;
          }
        }
      } while (drainPendingRerun && useNetworkStore.getState().isOnline);
    } finally {
      drainPendingRerun = false;
      useOutboxStore.setState({ isDraining: false });
      if (drainGeneration === myGeneration) {
        activeDrainPromise = null;
      }
    }
  })();

  return activeDrainPromise;
}

export function clearOutbox(): void {
  drainPendingRerun = false;
  useOutboxStore.setState({ items: [], isDraining: false });
}
