import { apiClient } from "./api-client";

export type SummarySinceRange = "24h" | "unread" | "all";

export interface AiSummaryActionItemDto {
  task: string;
  assignee?: string;
  messageId?: string;
}

export interface ChannelSummaryDto {
  id: string;
  workspaceId: string;
  channelId: string;
  userId: string;
  messageCount: number;
  fromMessageId: string | null;
  toMessageId: string | null;
  summaryMarkdown: string;
  keyDecisions: string[];
  actionItems: AiSummaryActionItemDto[];
  createdAt: string;
  provider: "openai" | "heuristic" | "cache";
}

export interface SynthesizedCitationDto {
  index: number;
  messageId: string;
  channelId: string;
  channelName: string;
  authorName: string;
  excerpt: string;
  createdAt: string;
}

export interface SearchSynthesisDto {
  answer: string;
  citations: SynthesizedCitationDto[];
  provider: "openai" | "heuristic";
}

export const aiKeys = {
  all: (workspaceId: string) => ["workspace", workspaceId, "ai"] as const,
  summary: (workspaceId: string, channelId: string, since: SummarySinceRange, limit = 100) =>
    ["workspace", workspaceId, "ai", "summary", channelId, since, limit] as const,
  searchSynthesis: (workspaceId: string, query: string) =>
    ["workspace", workspaceId, "ai", "search-synthesis", query] as const,
};

export async function getChannelSummary(
  workspaceId: string,
  channelId: string,
  since: SummarySinceRange = "24h",
  limit = 100,
): Promise<ChannelSummaryDto> {
  const res = await apiClient<{ summary: ChannelSummaryDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}/ai/summary?since=${since}&limit=${limit}`,
  );
  return res.summary;
}

export async function synthesizeSearch(
  workspaceId: string,
  query: string,
  channelIds?: string[],
): Promise<SearchSynthesisDto> {
  return apiClient<SearchSynthesisDto>(`/workspaces/${workspaceId}/ai/search-synthesis`, {
    method: "POST",
    body: JSON.stringify({
      query,
      ...(channelIds && channelIds.length > 0 ? { channelIds } : {}),
    }),
  });
}
