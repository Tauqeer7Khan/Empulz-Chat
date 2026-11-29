import type {
  AttachmentDto,
  PresignAttachmentInput,
  SearchMessagesResponseDto,
} from "@empulz/shared";
import { apiClient } from "./api-client";
import { mergePage, type ChannelMessageCache, type MessageDto } from "./message-cache";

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
  },
): Promise<MessageDto> {
  const payload: {
    clientMsgId: string;
    body: string;
    parentId?: string;
    mentions?: string[];
    attachmentIds?: string[];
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
  const res = await fetch(uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
    },
    body: file,
    credentials: "include",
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
