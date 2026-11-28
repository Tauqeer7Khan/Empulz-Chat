import type { SearchMessagesResponseDto } from "@empulz/shared";
import { apiClient } from "./api-client";
import { mergePage, type ChannelMessageCache, type MessageDto } from "./message-cache";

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

export async function postMessage(
  workspaceId: string,
  channelId: string,
  input: { clientMsgId: string; body: string; mentions?: string[] },
): Promise<MessageDto> {
  const payload =
    input.mentions && input.mentions.length > 0
      ? { clientMsgId: input.clientMsgId, body: input.body, mentions: input.mentions }
      : { clientMsgId: input.clientMsgId, body: input.body };

  const res = await apiClient<{ message: MessageDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}/messages`,
    {
      method: "POST",
      body: JSON.stringify(payload),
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

export const MAX_CATCHUP_PAGES = 5;

/**
 * Fetches missed messages via `after=<lastKnownId>` (up to 5 pages of 50)
 * AND refetches the latest page (`limit=50`) to reconcile missed edits/deletes/reactions.
 * If the gap exceeds 5 pages, replaces confirmed messages with the fresh latest page.
 */
export async function catchUpChannelMessages(
  currentCache: ChannelMessageCache | undefined,
  workspaceId: string,
  channelId: string,
  fetcher: typeof listMessages = listMessages,
): Promise<ChannelMessageCache> {
  const confirmed = (currentCache?.messages ?? []).filter(
    (m) => m.optimisticStatus !== "pending" && m.optimisticStatus !== "failed",
  );
  const lastKnownId = confirmed.length > 0 ? confirmed[confirmed.length - 1]!.id : null;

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
