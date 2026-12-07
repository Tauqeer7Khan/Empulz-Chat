import { apiClient } from "./api-client";

export type AnalyticsRangeDays = 7 | 14 | 30 | 90;

export interface AnalyticsSummaryDto {
  totalMessages: number;
  activeUsersAvg: number;
  filesShared: number;
  activeChannelsCount: number;
}

export interface AnalyticsTimeSeriesPointDto {
  date: string;
  activeUsers: number;
  totalMessages: number;
  publicMessages: number;
  privateMessages: number;
  dmMessages: number;
  filesUploaded: number;
}

export interface AnalyticsTopChannelDto {
  channelId: string;
  name: string;
  messageCount: number;
}

export interface AnalyticsOverviewDto {
  summary: AnalyticsSummaryDto;
  timeSeries: AnalyticsTimeSeriesPointDto[];
  topChannels: AnalyticsTopChannelDto[];
}

export const analyticsKeys = {
  overview: (workspaceId: string, days: AnalyticsRangeDays) =>
    ["workspace", workspaceId, "analytics", "overview", days] as const,
};

export async function getAnalyticsOverview(
  workspaceId: string,
  days: AnalyticsRangeDays = 14,
): Promise<AnalyticsOverviewDto> {
  return apiClient<AnalyticsOverviewDto>(
    `/workspaces/${workspaceId}/analytics/overview?days=${days}`,
  );
}

export async function refreshAnalytics(
  workspaceId: string,
): Promise<{ ok: boolean; targetDate: string; processedCount: number }> {
  return apiClient<{ ok: boolean; targetDate: string; processedCount: number }>(
    `/workspaces/${workspaceId}/analytics/refresh`,
    {
      method: "POST",
      body: JSON.stringify({}),
    },
  );
}
