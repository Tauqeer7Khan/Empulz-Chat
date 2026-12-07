import type {
  AttachmentDto,
  MessageBlock,
  MessageUnfurlDto,
  ParsedMentionDto,
  PollDto,
  SpecialMention,
} from "@empulz/shared";
import type { QueryClient } from "@tanstack/react-query";
import type { RealtimeIncomingFrame } from "./realtime";

export interface ReactionDto {
  emoji: string;
  count: number;
  reactedByMe: boolean;
}

export type { AttachmentDto, MessageUnfurlDto, ParsedMentionDto, SpecialMention };

export interface ForwardedFromDto {
  messageId: string;
  channelId: string;
  channelName: string;
  authorId: string;
  authorName: string;
  originalSnippet: string;
  createdAt: string;
}

export interface MessageDto {
  id: string;
  channelId: string;
  seq?: number;
  authorId: string;
  clientMsgId?: string;
  author: {
    displayName: string;
  };
  kind: "user" | "system" | "poll";
  body: string | null;
  poll?: PollDto | null;
  parentId?: string | null;
  replyCount?: number;
  lastReplyAt?: string | null;
  pinnedAt?: string | null;
  pinnedBy?: string | null;
  pinnedByName?: string | null;
  createdAt: string;
  editedAt: string | null;
  deletedAt: string | null;
  ephemeralExpiresAt?: string | null;
  isOneTimeView?: boolean;
  oneTimeViewedAt?: string | null;
  forwardedFromMessageId?: string | null;
  forwardedFrom?: ForwardedFromDto | null;
  blocks?: MessageBlock[] | null;
  reactions: ReactionDto[];
  mentions: string[];
  specialMentions?: SpecialMention[];
  parsedMentions?: ParsedMentionDto[];
  attachments?: AttachmentDto[];
  unfurls?: MessageUnfurlDto[];
}

export interface CachedMessage extends MessageDto {
  optimisticStatus?: "pending" | "failed";
  errorMessage?: string;
  retryAfterSeconds?: number;
  optimisticMentions?: string[];
  optimisticAttachmentIds?: string[];
}

export interface ChannelMessageCache {
  messages: CachedMessage[];
  hasMore: boolean;
  lastSeenSeq?: number;
}

export interface ChannelEventDto {
  id: string;
  workspaceId: string;
  channelId: string;
  seq: number;
  type:
    | "message.created"
    | "message.edited"
    | "message.deleted"
    | "reaction.added"
    | "reaction.removed"
    | "pin.changed";
  messageId: string | null;
  actorUserId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface ThreadCache {
  parentMessage: CachedMessage;
  replies: CachedMessage[];
  nextCursor: string | null;
}

export const EMPTY_MESSAGE_CACHE: ChannelMessageCache = {
  messages: [],
  hasMore: false,
};

export const messageKeys = {
  all: ["messages"] as const,
  workspace: (workspaceId: string) => ["messages", workspaceId] as const,
  channel: (workspaceId: string, channelId: string) =>
    ["messages", workspaceId, channelId] as const,
};

export const threadKeys = {
  all: ["thread"] as const,
  workspace: (workspaceId: string) => ["thread", workspaceId] as const,
  channel: (workspaceId: string, channelId: string) => ["thread", workspaceId, channelId] as const,
  detail: (workspaceId: string, channelId: string, parentId: string) =>
    ["thread", workspaceId, channelId, parentId] as const,
};

export const pinKeys = {
  all: ["pins"] as const,
  workspace: (workspaceId: string) => ["pins", workspaceId] as const,
  channel: (workspaceId: string, channelId: string) => ["pins", workspaceId, channelId] as const,
};

export function clearAllMessageCaches(client: QueryClient): void {
  client.removeQueries({ queryKey: messageKeys.all });
  client.removeQueries({ queryKey: threadKeys.all });
  client.removeQueries({ queryKey: pinKeys.all });
}

export function clearWorkspaceMessageCaches(client: QueryClient, workspaceId: string): void {
  client.removeQueries({ queryKey: messageKeys.workspace(workspaceId) });
  client.removeQueries({ queryKey: threadKeys.workspace(workspaceId) });
  client.removeQueries({ queryKey: pinKeys.workspace(workspaceId) });
}

function compareUuidAscending(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortAndPartition(messages: CachedMessage[]): CachedMessage[] {
  const confirmed: CachedMessage[] = [];
  const unresolved: CachedMessage[] = [];

  for (const item of messages) {
    if (item.optimisticStatus === "pending" || item.optimisticStatus === "failed") {
      unresolved.push(item);
    } else {
      confirmed.push(item);
    }
  }

  confirmed.sort((a, b) => compareUuidAscending(a.id, b.id));
  return [...confirmed, ...unresolved];
}

function computeMaxSeq(
  messages: CachedMessage[],
  ...extraSeqs: Array<number | undefined>
): number | undefined {
  let maxSeq: number | undefined;
  for (const seq of extraSeqs) {
    if (typeof seq === "number" && Number.isFinite(seq)) {
      maxSeq = maxSeq === undefined ? seq : Math.max(maxSeq, seq);
    }
  }
  for (const m of messages) {
    if (typeof m.seq === "number" && Number.isFinite(m.seq)) {
      maxSeq = maxSeq === undefined ? m.seq : Math.max(maxSeq, m.seq);
    }
  }
  return maxSeq;
}

function withMaxSeq(cache: ChannelMessageCache, extraSeq?: number): ChannelMessageCache {
  const lastSeenSeq = computeMaxSeq(cache.messages, cache.lastSeenSeq, extraSeq);
  return lastSeenSeq !== undefined ? { ...cache, lastSeenSeq } : cache;
}

export function mergePage(
  existing: ChannelMessageCache | undefined,
  incomingMessages: MessageDto[],
  options?: { hasMore?: boolean; replaceAll?: boolean },
): ChannelMessageCache {
  const base = existing ?? EMPTY_MESSAGE_CACHE;
  const unresolvedByClientId = new Map<string, CachedMessage>();
  const confirmedById = new Map<string, CachedMessage>();

  if (options?.replaceAll) {
    for (const item of base.messages) {
      if (
        (item.optimisticStatus === "pending" || item.optimisticStatus === "failed") &&
        item.clientMsgId
      ) {
        unresolvedByClientId.set(item.clientMsgId, item);
      }
    }
  } else {
    for (const item of base.messages) {
      if (item.optimisticStatus === "pending" || item.optimisticStatus === "failed") {
        if (item.clientMsgId) {
          unresolvedByClientId.set(item.clientMsgId, item);
        }
      } else {
        confirmedById.set(item.id, item);
      }
    }
  }

  for (const msg of incomingMessages) {
    if (msg.clientMsgId) {
      unresolvedByClientId.delete(msg.clientMsgId);
    }
    confirmedById.set(msg.id, { ...msg });
  }

  const nextMessages = sortAndPartition([
    ...confirmedById.values(),
    ...unresolvedByClientId.values(),
  ]);
  const lastSeenSeq = computeMaxSeq(
    nextMessages,
    options?.replaceAll ? undefined : base.lastSeenSeq,
  );
  return {
    messages: nextMessages,
    hasMore: options?.hasMore ?? base.hasMore,
    ...(lastSeenSeq !== undefined ? { lastSeenSeq } : {}),
  };
}

export function addOptimisticMessage(
  existing: ChannelMessageCache | undefined,
  input: {
    clientMsgId: string;
    channelId: string;
    authorId: string;
    authorDisplayName: string;
    body: string;
    mentions?: string[];
    attachmentIds?: string[];
    attachments?: AttachmentDto[];
    createdAt?: string;
  },
): ChannelMessageCache {
  const base = existing ?? EMPTY_MESSAGE_CACHE;
  const remaining = base.messages.filter((m) => m.clientMsgId !== input.clientMsgId);

  const pendingItem: CachedMessage = {
    id: `optimistic:${input.clientMsgId}`,
    channelId: input.channelId,
    authorId: input.authorId,
    clientMsgId: input.clientMsgId,
    author: { displayName: input.authorDisplayName },
    kind: "user",
    body: input.body,
    createdAt: input.createdAt ?? new Date().toISOString(),
    editedAt: null,
    deletedAt: null,
    reactions: [],
    mentions: input.mentions ?? [],
    attachments: input.attachments ?? [],
    optimisticMentions: input.mentions ?? [],
    optimisticAttachmentIds: input.attachmentIds ?? [],
    optimisticStatus: "pending",
  };

  return {
    ...base,
    messages: sortAndPartition([...remaining, pendingItem]),
  };
}

export function resolveOptimisticMessage(
  existing: ChannelMessageCache | undefined,
  clientMsgId: string,
  serverMessage: MessageDto,
): ChannelMessageCache {
  const base = existing ?? EMPTY_MESSAGE_CACHE;
  const filtered = base.messages.filter(
    (m) => m.clientMsgId !== clientMsgId && m.id !== serverMessage.id,
  );
  const nextMessages = sortAndPartition([...filtered, { ...serverMessage }]);
  return withMaxSeq({
    ...base,
    messages: nextMessages,
  });
}

export function markOptimisticFailed(
  existing: ChannelMessageCache | undefined,
  clientMsgId: string,
  errorInfo: { errorMessage: string; retryAfterSeconds?: number },
): ChannelMessageCache {
  const base = existing ?? EMPTY_MESSAGE_CACHE;
  return {
    ...base,
    messages: base.messages.map((m) =>
      m.clientMsgId === clientMsgId
        ? {
            ...m,
            optimisticStatus: "failed",
            errorMessage: errorInfo.errorMessage,
            retryAfterSeconds: errorInfo.retryAfterSeconds,
          }
        : m,
    ),
  };
}

export function discardOptimisticMessage(
  existing: ChannelMessageCache | undefined,
  clientMsgId: string,
): ChannelMessageCache {
  const base = existing ?? EMPTY_MESSAGE_CACHE;
  return {
    ...base,
    messages: base.messages.filter((m) => m.clientMsgId !== clientMsgId),
  };
}

export function toggleOptimisticReaction(
  existing: ChannelMessageCache | undefined,
  messageId: string,
  emoji: string,
  add: boolean,
): ChannelMessageCache {
  const base = existing ?? EMPTY_MESSAGE_CACHE;
  return {
    ...base,
    messages: base.messages.map((m) => {
      if (m.id !== messageId) return m;
      const existingReaction = m.reactions.find((r) => r.emoji === emoji);

      if (add) {
        if (existingReaction?.reactedByMe) return m;
        if (existingReaction) {
          return {
            ...m,
            reactions: m.reactions.map((r) =>
              r.emoji === emoji ? { ...r, count: r.count + 1, reactedByMe: true } : r,
            ),
          };
        }
        return {
          ...m,
          reactions: [...m.reactions, { emoji, count: 1, reactedByMe: true }],
        };
      }

      if (!existingReaction || !existingReaction.reactedByMe) return m;
      const nextCount = existingReaction.count - 1;
      return {
        ...m,
        reactions:
          nextCount <= 0
            ? m.reactions.filter((r) => r.emoji !== emoji)
            : m.reactions.map((r) =>
                r.emoji === emoji ? { ...r, count: nextCount, reactedByMe: false } : r,
              ),
      };
    }),
  };
}

export function applyServerEvent(
  existing: ChannelMessageCache | undefined,
  frame: RealtimeIncomingFrame,
  currentUserId: string,
): ChannelMessageCache {
  const base = existing ?? EMPTY_MESSAGE_CACHE;
  const next = applyServerEventCore(base, frame, currentUserId);
  const frameSeq =
    typeof frame.seq === "number"
      ? frame.seq
      : typeof (frame.data as { seq?: unknown } | undefined)?.seq === "number"
        ? (frame.data as { seq: number }).seq
        : undefined;
  return withMaxSeq(next, frameSeq);
}

function applyServerEventCore(
  base: ChannelMessageCache,
  frame: RealtimeIncomingFrame,
  currentUserId: string,
): ChannelMessageCache {
  if (frame.type === "message.created") {
    const incoming = frame.data as MessageDto | undefined;
    if (!incoming || !incoming.id || incoming.parentId) return base;

    // Dedupe by message id
    if (base.messages.some((m) => m.id === incoming.id)) {
      return base;
    }

    // While sender has a pending send in this channel, ignore own-author echo (POST resolves cleanly)
    const hasPendingSend = base.messages.some((m) => m.optimisticStatus === "pending");
    if (hasPendingSend && incoming.authorId === currentUserId) {
      return base;
    }

    return {
      ...base,
      messages: sortAndPartition([...base.messages, { ...incoming }]),
    };
  }

  if (frame.type === "message.thread_reply") {
    const payload = frame.data as
      { parentId?: string; replyCount?: number; lastReplyAt?: string | null } | undefined;
    if (!payload?.parentId) return base;

    return {
      ...base,
      messages: base.messages.map((m) =>
        m.id === payload.parentId
          ? {
              ...m,
              replyCount:
                typeof payload.replyCount === "number"
                  ? payload.replyCount
                  : (m.replyCount ?? 0) + 1,
              lastReplyAt: payload.lastReplyAt ?? frame.ts ?? m.lastReplyAt ?? null,
            }
          : m,
      ),
    };
  }

  if (frame.type === "message.updated") {
    const updated = frame.data as Partial<MessageDto> | undefined;
    if (!updated?.id) return base;

    return {
      ...base,
      messages: base.messages.map((m) =>
        m.id === updated.id
          ? {
              ...m,
              body: updated.body !== undefined ? updated.body : m.body,
              editedAt: updated.editedAt !== undefined ? updated.editedAt : m.editedAt,
              mentions: updated.mentions !== undefined ? updated.mentions : m.mentions,
            }
          : m,
      ),
    };
  }

  if (frame.type === "message.deleted") {
    const deleted = frame.data as Partial<MessageDto> | undefined;
    if (!deleted?.id) return base;

    return {
      ...base,
      messages: base.messages.map((m) =>
        m.id === deleted.id
          ? {
              ...m,
              deletedAt: deleted.deletedAt ?? frame.ts ?? new Date().toISOString(),
              body: "",
              pinnedAt: null,
              pinnedBy: null,
              pinnedByName: null,
              reactions: [],
              attachments: [],
              unfurls: [],
            }
          : m,
      ),
    };
  }

  if (frame.type === "message.pinned") {
    const payload = frame.data as
      | {
          message?: Partial<MessageDto>;
          messageId?: string;
          pinnedAt?: string | null;
          pinnedBy?: { id?: string; displayName?: string | null } | string | null;
        }
      | undefined;
    const msgId = payload?.message?.id ?? payload?.messageId;
    if (!msgId) return base;

    const pinnedAt =
      payload?.message?.pinnedAt ?? payload?.pinnedAt ?? frame.ts ?? new Date().toISOString();
    const pinnedBy =
      payload?.message?.pinnedBy ??
      (typeof payload?.pinnedBy === "string" ? payload.pinnedBy : payload?.pinnedBy?.id) ??
      null;
    const pinnedByName =
      payload?.message?.pinnedByName ??
      (typeof payload?.pinnedBy === "object" && payload?.pinnedBy !== null
        ? (payload.pinnedBy.displayName ?? null)
        : null);

    return {
      ...base,
      messages: base.messages.map((m) =>
        m.id === msgId ? { ...m, pinnedAt, pinnedBy, pinnedByName } : m,
      ),
    };
  }

  if (frame.type === "message.unpinned") {
    const payload = frame.data as { messageId?: string } | undefined;
    if (!payload?.messageId) return base;

    return {
      ...base,
      messages: base.messages.map((m) =>
        m.id === payload.messageId
          ? { ...m, pinnedAt: null, pinnedBy: null, pinnedByName: null }
          : m,
      ),
    };
  }

  if (frame.type === "message.unfurl") {
    const payload = frame.data as
      { messageId?: string; unfurls?: MessageUnfurlDto[]; unfurl?: MessageUnfurlDto } | undefined;
    if (!payload) return base;

    const incomingList = Array.isArray(payload.unfurls)
      ? payload.unfurls
      : payload.unfurl
        ? [payload.unfurl]
        : [];
    const targetMessageId = payload.messageId ?? incomingList[0]?.messageId;
    if (!targetMessageId || incomingList.length === 0) return base;

    return {
      ...base,
      messages: base.messages.map((m) => {
        if (m.id !== targetMessageId || m.deletedAt !== null) return m;
        const merged = [...(m.unfurls ?? [])];
        for (const item of incomingList) {
          const existingIdx = merged.findIndex((u) => u.id === item.id || u.url === item.url);
          if (existingIdx >= 0) {
            merged[existingIdx] = item;
          } else {
            merged.push(item);
          }
        }
        return {
          ...m,
          unfurls: merged,
        };
      }),
    };
  }

  if (frame.type === "reaction.added") {
    const payload = frame.data as
      { messageId?: string; userId?: string; emoji?: string } | undefined;
    if (!payload?.messageId || !payload.emoji) return base;

    const isMine = payload.userId === currentUserId;
    return {
      ...base,
      messages: base.messages.map((m) => {
        if (m.id !== payload.messageId) return m;
        const found = m.reactions.find((r) => r.emoji === payload.emoji);
        if (found) {
          if (isMine && found.reactedByMe) {
            return m;
          }
          return {
            ...m,
            reactions: m.reactions.map((r) =>
              r.emoji === payload.emoji
                ? {
                    ...r,
                    count: r.count + 1,
                    reactedByMe: isMine ? true : r.reactedByMe,
                  }
                : r,
            ),
          };
        }
        return {
          ...m,
          reactions: [...m.reactions, { emoji: payload.emoji!, count: 1, reactedByMe: isMine }],
        };
      }),
    };
  }

  if (frame.type === "reaction.removed") {
    const payload = frame.data as
      { messageId?: string; userId?: string; emoji?: string } | undefined;
    if (!payload?.messageId || !payload.emoji) return base;

    const isMine = payload.userId === currentUserId;
    return {
      ...base,
      messages: base.messages.map((m) => {
        if (m.id !== payload.messageId) return m;
        const found = m.reactions.find((r) => r.emoji === payload.emoji);
        if (!found || (isMine && !found.reactedByMe)) {
          return m;
        }
        const nextCount = found.count - 1;
        return {
          ...m,
          reactions:
            nextCount <= 0
              ? m.reactions.filter((r) => r.emoji !== payload.emoji)
              : m.reactions.map((r) =>
                  r.emoji === payload.emoji
                    ? {
                        ...r,
                        count: nextCount,
                        reactedByMe: isMine ? false : r.reactedByMe,
                      }
                    : r,
                ),
        };
      }),
    };
  }

  return base;
}

/**
 * Replays an ordered slice of `channel_events` onto the cached message list
 * and advances `lastSeenSeq`.
 */
export function applyChannelEvents(
  existing: ChannelMessageCache | undefined,
  events: ChannelEventDto[],
  currentUserId: string,
): ChannelMessageCache {
  let acc = existing ?? EMPTY_MESSAGE_CACHE;
  for (const ev of events) {
    const payload = ev.payload ?? {};
    const targetMsgId =
      ev.messageId ?? (typeof payload.messageId === "string" ? payload.messageId : undefined);

    if (ev.type === "message.created") {
      if (payload.message && typeof payload.message === "object") {
        acc = applyServerEvent(
          acc,
          { type: "message.created", seq: ev.seq, ts: ev.createdAt, data: payload.message },
          currentUserId,
        );
      } else {
        acc = withMaxSeq(acc, ev.seq);
      }
      continue;
    }

    if (ev.type === "message.edited") {
      if (targetMsgId) {
        acc = applyServerEvent(
          acc,
          {
            type: "message.updated",
            seq: ev.seq,
            ts: ev.createdAt,
            data: {
              id: targetMsgId,
              ...(typeof payload.body === "string" ? { body: payload.body } : {}),
              editedAt: typeof payload.editedAt === "string" ? payload.editedAt : ev.createdAt,
            },
          },
          currentUserId,
        );
      } else {
        acc = withMaxSeq(acc, ev.seq);
      }
      continue;
    }

    if (ev.type === "message.deleted") {
      if (targetMsgId) {
        acc = applyServerEvent(
          acc,
          {
            type: "message.deleted",
            seq: ev.seq,
            ts: ev.createdAt,
            data: { id: targetMsgId, deletedAt: ev.createdAt },
          },
          currentUserId,
        );
      } else {
        acc = withMaxSeq(acc, ev.seq);
      }
      continue;
    }

    if (ev.type === "reaction.added" || ev.type === "reaction.removed") {
      acc = applyServerEvent(
        acc,
        {
          type: ev.type,
          seq: ev.seq,
          ts: ev.createdAt,
          data: {
            messageId: targetMsgId,
            userId:
              ev.actorUserId ?? (typeof payload.userId === "string" ? payload.userId : undefined),
            emoji: typeof payload.emoji === "string" ? payload.emoji : undefined,
          },
        },
        currentUserId,
      );
      continue;
    }

    if (ev.type === "pin.changed") {
      const pinned = Boolean(payload.pinned);
      acc = applyServerEvent(
        acc,
        {
          type: pinned ? "message.pinned" : "message.unpinned",
          seq: ev.seq,
          ts: ev.createdAt,
          data: pinned
            ? { messageId: targetMsgId, pinnedAt: ev.createdAt, pinnedBy: ev.actorUserId }
            : { messageId: targetMsgId },
        },
        currentUserId,
      );
    }
  }
  return acc;
}

export function applyThreadServerEvent(
  existing: ThreadCache | undefined,
  frame: RealtimeIncomingFrame,
  currentUserId: string,
): ThreadCache | undefined {
  if (!existing) return existing;

  if (frame.type === "message.created") {
    const incoming = frame.data as MessageDto | undefined;
    if (!incoming || incoming.parentId !== existing.parentMessage.id) {
      return existing;
    }
    // Strip parentId temporarily so applyServerEvent appends to replies cache
    const replyAsListMsg: MessageDto = { ...incoming, parentId: null };
    const nextReplies = applyServerEvent(
      { messages: existing.replies, hasMore: Boolean(existing.nextCursor) },
      { ...frame, data: replyAsListMsg },
      currentUserId,
    );
    return {
      ...existing,
      replies: nextReplies.messages.map((m) => ({ ...m, parentId: existing.parentMessage.id })),
    };
  }

  if (frame.type === "message.thread_reply") {
    const payload = frame.data as
      | {
          parentId?: string;
          replyCount?: number;
          lastReplyAt?: string | null;
          reply?: MessageDto;
        }
      | undefined;
    if (!payload?.parentId || payload.parentId !== existing.parentMessage.id) {
      return existing;
    }
    const nextParent: CachedMessage = {
      ...existing.parentMessage,
      replyCount:
        typeof payload.replyCount === "number"
          ? payload.replyCount
          : (existing.parentMessage.replyCount ?? 0) + 1,
      lastReplyAt: payload.lastReplyAt ?? frame.ts ?? existing.parentMessage.lastReplyAt ?? null,
    };

    if (!payload.reply) {
      return { ...existing, parentMessage: nextParent };
    }

    const nextReplies = applyServerEvent(
      { messages: existing.replies, hasMore: Boolean(existing.nextCursor) },
      { ...frame, type: "message.created", data: { ...payload.reply, parentId: null } },
      currentUserId,
    );
    return {
      ...existing,
      parentMessage: nextParent,
      replies: nextReplies.messages.map((m) => ({ ...m, parentId: existing.parentMessage.id })),
    };
  }

  const nextParentState = applyServerEvent(
    { messages: [existing.parentMessage], hasMore: false },
    frame,
    currentUserId,
  );
  const nextRepliesState = applyServerEvent(
    { messages: existing.replies, hasMore: Boolean(existing.nextCursor) },
    frame,
    currentUserId,
  );

  return {
    ...existing,
    parentMessage: nextParentState.messages[0] ?? existing.parentMessage,
    replies: nextRepliesState.messages,
  };
}
