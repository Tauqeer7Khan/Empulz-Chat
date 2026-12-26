import type {
  AttachmentDto,
  CreatePollInput,
  PollDto,
  PresignAttachmentInput,
  ScheduledMessageDto,
  SearchMessagesResponseDto,
} from "@empulz/shared";
import { apiClient } from "./api-client";
import { HEALTH_BASE_URL } from "./env";
import {
  applyChannelEvents,
  mergePage,
  type ChannelEventDto,
  type ChannelMessageCache,
  type MessageDto,
} from "./message-cache";

export interface PresignAttachmentResult {
  uploadUrl: string;
  attachmentId: string;
  storageKey: string;
}

export interface MessagesPageResponse {
  messages: MessageDto[];
  hasMore: boolean;
}

export async function listMessages(
  workspaceId: string,
  channelId: string,
  params?: { before?: string; after?: string; limit?: number },
): Promise<MessagesPageResponse> {
  const sp = new URLSearchParams();
  if (params?.before) sp.set("before", params.before);
  if (params?.after) sp.set("after", params.after);
  sp.set("limit", String(params?.limit ?? 50));

  return apiClient<MessagesPageResponse>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages?${sp.toString()}`,
  );
}

export interface ThreadMessagesResponse {
  parentMessage: MessageDto;
  replies: MessageDto[];
  nextCursor: string | null;
}

export async function fetchThreadMessages(
  workspaceId: string,
  channelId: string,
  messageId: string,
  params?: { cursor?: string; limit?: number },
): Promise<ThreadMessagesResponse> {
  const sp = new URLSearchParams();
  if (params?.cursor) sp.set("cursor", params.cursor);
  if (params?.limit !== undefined) sp.set("limit", String(params.limit));
  const qs = sp.toString();
  return apiClient<ThreadMessagesResponse>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages/${messageId}/thread${qs ? `?${qs}` : ""}`,
  );
}

export async function postMessage(
  workspaceId: string,
  channelId: string,
  input: {
    clientMsgId: string;
    body: string;
    parentId?: string;
    mentions?: string[];
    attachmentIds?: string[];
    ephemeralTtlSeconds?: 60 | 3600 | 86400 | 604800;
    isOneTimeView?: boolean;
    keepalive?: boolean;
  },
): Promise<MessageDto> {
  const payload: {
    clientMsgId: string;
    body: string;
    parentId?: string;
    mentions?: string[];
    attachmentIds?: string[];
    ephemeralTtlSeconds?: 60 | 3600 | 86400 | 604800;
    isOneTimeView?: boolean;
  } = {
    clientMsgId: input.clientMsgId,
    body: input.body,
  };
  if (input.parentId) {
    payload.parentId = input.parentId;
  }
  if (input.mentions && input.mentions.length > 0) {
    payload.mentions = input.mentions;
  }
  if (input.attachmentIds && input.attachmentIds.length > 0) {
    payload.attachmentIds = input.attachmentIds;
  }
  if (input.ephemeralTtlSeconds) {
    payload.ephemeralTtlSeconds = input.ephemeralTtlSeconds;
  }
  if (input.isOneTimeView) {
    payload.isOneTimeView = true;
  }

  const res = await apiClient<{ message: MessageDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages`,
    {
      method: "POST",
      body: JSON.stringify(payload),
      ...(input.keepalive ? { keepalive: true } : {}),
    },
  );
  return res.message;
}

export async function revealSecretMessage(
  workspaceId: string,
  messageId: string,
): Promise<{ secretContent: string }> {
  return apiClient<{ secretContent: string }>(
    `/workspaces/${workspaceId}/messages/${messageId}/reveal-secret`,
    { method: "POST" },
  );
}

export async function forwardMessage(
  workspaceId: string,
  messageId: string,
  input: { targetChannelId: string; comment?: string },
): Promise<MessageDto> {
  const res = await apiClient<{ message: MessageDto }>(
    `/workspaces/${workspaceId}/messages/${messageId}/forward`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return res.message;
}

export async function editMessage(
  workspaceId: string,
  channelId: string,
  messageId: string,
  body: string,
): Promise<MessageDto> {
  const res = await apiClient<{ message: MessageDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages/${messageId}`,
    {
      method: "PATCH",
      body: JSON.stringify({ body }),
    },
  );
  return res.message;
}

export async function deleteMessage(
  workspaceId: string,
  channelId: string,
  messageId: string,
): Promise<void> {
  await apiClient<{ status: string }>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages/${messageId}`,
    { method: "DELETE" },
  );
}

export async function addReaction(
  workspaceId: string,
  channelId: string,
  messageId: string,
  emoji: string,
): Promise<void> {
  await apiClient<{ status: string }>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`,
    { method: "PUT" },
  );
}

export async function removeReaction(
  workspaceId: string,
  channelId: string,
  messageId: string,
  emoji: string,
): Promise<void> {
  await apiClient<{ status: string }>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}`,
    { method: "DELETE" },
  );
}

export interface PinMessageResponse {
  ok: boolean;
  message: MessageDto;
}

export interface UnpinMessageResponse {
  ok: boolean;
  messageId: string;
}

export async function pinMessage(
  workspaceId: string,
  channelId: string,
  messageId: string,
): Promise<PinMessageResponse> {
  return apiClient<PinMessageResponse>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages/${messageId}/pin`,
    { method: "POST" },
  );
}

export async function unpinMessage(
  workspaceId: string,
  channelId: string,
  messageId: string,
): Promise<UnpinMessageResponse> {
  return apiClient<UnpinMessageResponse>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages/${messageId}/pin`,
    { method: "DELETE" },
  );
}

export async function listPinnedMessages(
  workspaceId: string,
  channelId: string,
): Promise<MessageDto[]> {
  const res = await apiClient<{ pinnedMessages?: MessageDto[] }>(
    `/workspaces/${workspaceId}/channels/${channelId}/pins`,
  );
  return Array.isArray(res?.pinnedMessages) ? res.pinnedMessages : [];
}

export interface MarkChannelReadResponse {
  lastReadMessageId: string;
  mentionCount: number;
}

export async function markChannelRead(
  workspaceId: string,
  channelId: string,
  messageId: string,
): Promise<MarkChannelReadResponse> {
  return apiClient<MarkChannelReadResponse>(
    `/workspaces/${workspaceId}/channels/${channelId}/read`,
    {
      method: "POST",
      body: JSON.stringify({ messageId }),
    },
  );
}

export interface MessageEditDto {
  id: string;
  messageId: string;
  previousBody: string;
  editedBy: string;
  editedByName: string;
  editedAt: string;
}

export interface ListMessageEditsResponse {
  edits: MessageEditDto[];
  nextCursor: string | null;
  hasMore: boolean;
}

export async function listMessageEdits(
  workspaceId: string,
  messageId: string,
  options: { cursor?: string; limit?: number } = {},
): Promise<ListMessageEditsResponse> {
  const params = new URLSearchParams();
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.limit) params.set("limit", String(options.limit));
  const qs = params.toString();
  return apiClient<ListMessageEditsResponse>(
    `/workspaces/${workspaceId}/messages/${messageId}/edits${qs ? `?${qs}` : ""}`,
  );
}

export interface MarkUnreadResponse {
  lastReadMessageId: string | null;
  mentionCount: number;
}

export async function markMessageUnread(
  workspaceId: string,
  channelId: string,
  messageId: string,
): Promise<MarkUnreadResponse> {
  return apiClient<MarkUnreadResponse>(`/workspaces/${workspaceId}/channels/${channelId}/unread`, {
    method: "POST",
    body: JSON.stringify({ messageId }),
  });
}

export interface MessageReceiptUserDto {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  role: "superadmin" | "admin" | "member";
}

export interface MessageReceiptsResponse {
  readBy: MessageReceiptUserDto[];
  notReadBy: MessageReceiptUserDto[];
}

export async function getMessageReceipts(
  workspaceId: string,
  channelId: string,
  messageId: string,
): Promise<MessageReceiptsResponse> {
  return apiClient<MessageReceiptsResponse>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages/${messageId}/receipts`,
  );
}

export interface MessageReactorDto {
  emoji: string;
  userId: string;
  displayName: string;
  avatarUrl: string | null;
}

export async function listMessageReactors(
  workspaceId: string,
  channelId: string,
  messageId: string,
): Promise<MessageReactorDto[]> {
  const res = await apiClient<{ reactions: MessageReactorDto[] }>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages/${messageId}/reactions`,
  );
  return res.reactions;
}

export type SharedItemType = "all" | "photos" | "videos" | "docs" | "links";
export type SharedItemSort = "latest" | "oldest";

export interface SharedFileDto {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  url: string;
  thumbnailUrl: string | null;
}

/** A file, or the links of one message */
export interface SharedItemDto {
  id: string;
  messageId: string;
  channelId: string;
  /** Null for a direct message */
  channelName: string | null;
  workspaceId: string;
  workspaceName: string;
  senderName: string;
  createdAt: string;
  links: string[];
  file: SharedFileDto | null;
}

/** Files or links from all servers of the user, or from one of them. */
export async function listSharedItems(options: {
  type: SharedItemType;
  sort: SharedItemSort;
  mine: boolean;
  workspaceId?: string;
  cursor?: string;
}): Promise<{ items: SharedItemDto[]; nextCursor: string | null }> {
  const params = new URLSearchParams({
    type: options.type,
    sort: options.sort,
    mine: String(options.mine),
  });
  if (options.workspaceId) params.set("workspaceId", options.workspaceId);
  if (options.cursor) params.set("cursor", options.cursor);
  return apiClient(`/files?${params.toString()}`);
}

export interface UnreadChannelItemDto {
  channelId: string;
  channelName: string | null;
  channelType: "public" | "private" | "dm";
  isGroupDm: boolean;
  otherUserDisplayName: string | null;
  unreadCount: number;
  mentionCount: number;
  lastReadMessageId: string | null;
  latestMessageId: string;
  latestAuthorId: string | null;
  latestAuthorDisplayName: string | null;
  latestExcerpt: string;
  latestCreatedAt: string;
}

export interface ListUnreadsResponse {
  items: UnreadChannelItemDto[];
  nextCursor: string | null;
  hasMore: boolean;
}

export async function listUnreads(
  workspaceId: string,
  options: { cursor?: string; limit?: number } = {},
): Promise<ListUnreadsResponse> {
  const params = new URLSearchParams();
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.limit) params.set("limit", String(options.limit));
  const qs = params.toString();
  return apiClient<ListUnreadsResponse>(`/workspaces/${workspaceId}/unreads${qs ? `?${qs}` : ""}`);
}

export interface MentionReactionItemDto {
  id: string;
  kind: "mention" | "reaction";
  channelId: string;
  channelName: string | null;
  channelType: "public" | "private" | "dm";
  isGroupDm: boolean;
  otherUserDisplayName: string | null;
  messageId: string;
  actorId: string;
  actorDisplayName: string;
  emoji: string | null;
  excerpt: string;
  occurredAt: string;
}

export interface ListMentionsReactionsResponse {
  items: MentionReactionItemDto[];
  nextCursor: string | null;
  hasMore: boolean;
}

export async function listMentionsReactions(
  workspaceId: string,
  options: { cursor?: string; limit?: number } = {},
): Promise<ListMentionsReactionsResponse> {
  const params = new URLSearchParams();
  if (options.cursor) params.set("cursor", options.cursor);
  if (options.limit) params.set("limit", String(options.limit));
  const qs = params.toString();
  return apiClient<ListMentionsReactionsResponse>(
    `/workspaces/${workspaceId}/mentions-reactions${qs ? `?${qs}` : ""}`,
  );
}

export const MAX_CATCHUP_PAGES = 5;
export const DELTA_SYNC_LIMIT = 100;

export interface ListChannelEventsResponse {
  events: ChannelEventDto[];
  nextAfterSeq: number;
  hasMore: boolean;
}

export async function listChannelEvents(
  workspaceId: string,
  channelId: string,
  params: { afterSeq: number; limit?: number },
): Promise<ListChannelEventsResponse> {
  const sp = new URLSearchParams();
  sp.set("after_seq", String(params.afterSeq));
  sp.set("limit", String(params.limit ?? DELTA_SYNC_LIMIT));
  return apiClient<ListChannelEventsResponse>(
    `/workspaces/${workspaceId}/channels/${channelId}/events?${sp.toString()}`,
  );
}

/**
 * Catches up a channel's message cache using `channel_events?after_seq=<lastSeenSeq>&limit=100`
 * when `lastSeenSeq` is known, falling back to a full latest-page refetch when the gap
 * exceeds 100 events or the events endpoint errors.
 */
export async function catchUpChannelMessages(
  currentCache: ChannelMessageCache | undefined,
  workspaceId: string,
  channelId: string,
  fetcher: typeof listMessages = listMessages,
  eventsFetcher: typeof listChannelEvents = listChannelEvents,
  currentUserId = "",
): Promise<ChannelMessageCache> {
  const confirmed = (currentCache?.messages ?? []).filter(
    (m) => m.optimisticStatus !== "pending" && m.optimisticStatus !== "failed",
  );
  const lastKnownId = confirmed.length > 0 ? confirmed[confirmed.length - 1]!.id : null;

  if (typeof currentCache?.lastSeenSeq === "number" && currentCache.lastSeenSeq > 0) {
    try {
      const eventsRes = await eventsFetcher(workspaceId, channelId, {
        afterSeq: currentCache.lastSeenSeq,
        limit: DELTA_SYNC_LIMIT,
      });

      if (eventsRes.hasMore || eventsRes.events.length > DELTA_SYNC_LIMIT) {
        const latest = await fetcher(workspaceId, channelId, { limit: 50 });
        return mergePage(currentCache, latest.messages, {
          hasMore: latest.hasMore,
          replaceAll: true,
        });
      }

      if (eventsRes.events.length === 0) {
        return currentCache;
      }

      let nextCache = currentCache;
      const needsHydratedCreates = eventsRes.events.some(
        (ev) => ev.type === "message.created" && !ev.payload?.message,
      );
      const needsHydratedEdits = eventsRes.events.some(
        (ev) => ev.type === "message.edited" && typeof ev.payload?.body !== "string",
      );

      if (needsHydratedEdits) {
        const latest = await fetcher(workspaceId, channelId, { limit: 50 });
        nextCache = mergePage(nextCache, latest.messages);
      } else if (needsHydratedCreates) {
        const deltaPage = await fetcher(
          workspaceId,
          channelId,
          lastKnownId ? { after: lastKnownId, limit: DELTA_SYNC_LIMIT } : { limit: 50 },
        );
        nextCache = mergePage(nextCache, deltaPage.messages);
      }

      return applyChannelEvents(nextCache, eventsRes.events, currentUserId);
    } catch {
      const latest = await fetcher(workspaceId, channelId, { limit: 50 });
      return mergePage(currentCache, latest.messages, {
        hasMore: latest.hasMore,
        replaceAll: true,
      });
    }
  }

  if (!lastKnownId) {
    const latest = await fetcher(workspaceId, channelId, { limit: 50 });
    return mergePage(currentCache, latest.messages, {
      hasMore: latest.hasMore,
      replaceAll: true,
    });
  }

  let cursor = lastKnownId;
  const caughtUpMessages: MessageDto[] = [];
  let exceededPageLimit = false;

  for (let pageIndex = 0; pageIndex < MAX_CATCHUP_PAGES; pageIndex += 1) {
    const page = await fetcher(workspaceId, channelId, { after: cursor, limit: 50 });
    if (page.messages.length === 0) {
      break;
    }
    caughtUpMessages.push(...page.messages);
    cursor = page.messages[page.messages.length - 1]!.id;

    if (!page.hasMore) {
      break;
    }
    if (pageIndex === MAX_CATCHUP_PAGES - 1) {
      exceededPageLimit = true;
    }
  }

  const latest = await fetcher(workspaceId, channelId, { limit: 50 });

  if (exceededPageLimit) {
    return mergePage(currentCache, latest.messages, {
      hasMore: latest.hasMore,
      replaceAll: true,
    });
  }

  const withAfter = mergePage(currentCache, caughtUpMessages);
  return mergePage(withAfter, latest.messages);
}

export async function searchMessages(
  workspaceId: string,
  params: { q: string; channelId?: string; authorId?: string; before?: string; limit?: number },
): Promise<SearchMessagesResponseDto["data"]> {
  const sp = new URLSearchParams();
  sp.set("q", params.q.trim());
  if (params.channelId) sp.set("channelId", params.channelId);
  if (params.authorId) sp.set("authorId", params.authorId);
  if (params.before) sp.set("before", params.before);
  if (params.limit !== undefined) sp.set("limit", String(params.limit));

  const res = await apiClient<SearchMessagesResponseDto>(
    `/workspaces/${workspaceId}/messages/search?${sp.toString()}`,
  );
  return res.data;
}

export async function presignAttachment(
  workspaceId: string,
  input: PresignAttachmentInput,
): Promise<PresignAttachmentResult> {
  const res = await apiClient<{ data: PresignAttachmentResult }>(
    `/workspaces/${workspaceId}/attachments/presign`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return res.data;
}

export async function uploadFileDirect(
  uploadUrl: string,
  file: File,
  onProgress?: (percent: number) => void,
): Promise<void> {
  onProgress?.(0);
  const isRelativeApiUpload = uploadUrl.startsWith("/") && !uploadUrl.startsWith("//");
  const targetUrl =
    isRelativeApiUpload && HEALTH_BASE_URL !== "/api"
      ? `${HEALTH_BASE_URL}${uploadUrl}`
      : uploadUrl;
  const res = await fetch(targetUrl, {
    method: "PUT",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
    },
    body: file,
    credentials: isRelativeApiUpload ? "include" : "omit",
  });
  if (!res.ok) {
    let message = `Upload failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body?.error?.message) {
        message = body.error.message;
      }
    } catch {
      // ignore non-JSON body
    }
    throw new Error(message);
  }
  onProgress?.(100);
}

export async function completeAttachment(
  workspaceId: string,
  attachmentId: string,
): Promise<AttachmentDto> {
  const res = await apiClient<{ data: { attachment: AttachmentDto } }>(
    `/workspaces/${workspaceId}/attachments/${attachmentId}/complete`,
    {
      method: "POST",
    },
  );
  return res.data.attachment;
}

export async function createPoll(
  workspaceId: string,
  channelId: string,
  input: CreatePollInput,
): Promise<{ message: MessageDto; poll: PollDto }> {
  return apiClient<{ message: MessageDto; poll: PollDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}/polls`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function votePoll(
  workspaceId: string,
  pollId: string,
  optionIds: string[],
): Promise<PollDto> {
  const res = await apiClient<{ poll: PollDto }>(
    `/workspaces/${workspaceId}/polls/${pollId}/vote`,
    {
      method: "POST",
      body: JSON.stringify({ optionIds }),
    },
  );
  return res.poll;
}

export async function closePoll(workspaceId: string, pollId: string): Promise<PollDto> {
  const res = await apiClient<{ poll: PollDto }>(
    `/workspaces/${workspaceId}/polls/${pollId}/close`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
  return res.poll;
}

export async function createScheduledMessage(
  workspaceId: string,
  channelId: string,
  input: { body: string; scheduledFor: string },
): Promise<ScheduledMessageDto> {
  const res = await apiClient<{ scheduledMessage: ScheduledMessageDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}/scheduled-messages`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
  return res.scheduledMessage;
}

export async function listScheduledMessages(
  workspaceId: string,
  channelId: string,
): Promise<ScheduledMessageDto[]> {
  const res = await apiClient<{ scheduledMessages: ScheduledMessageDto[] }>(
    `/workspaces/${workspaceId}/channels/${channelId}/scheduled-messages`,
  );
  return res.scheduledMessages;
}

export async function cancelScheduledMessage(workspaceId: string, id: string): Promise<void> {
  await apiClient<{ ok: boolean }>(`/workspaces/${workspaceId}/scheduled-messages/${id}`, {
    method: "DELETE",
  });
}
