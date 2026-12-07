import type { CanvasHistoryResponseDto, ChannelCanvasDto } from "@empulz/shared";
import { apiClient } from "./api-client";

export const canvasKeys = {
  detail: (workspaceId: string, channelId: string) =>
    ["workspace", workspaceId, "channel", channelId, "canvas"] as const,
  history: (workspaceId: string, channelId: string) =>
    ["workspace", workspaceId, "channel", channelId, "canvas-history"] as const,
};

export async function getChannelCanvas(
  workspaceId: string,
  channelId: string,
): Promise<ChannelCanvasDto> {
  const data = await apiClient<{ canvas: ChannelCanvasDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}/canvas`,
  );
  return data.canvas;
}

export async function updateChannelCanvas(
  workspaceId: string,
  channelId: string,
  content: string,
  expectedVersion: number,
): Promise<ChannelCanvasDto> {
  const data = await apiClient<{ canvas: ChannelCanvasDto }>(
    `/workspaces/${workspaceId}/channels/${channelId}/canvas`,
    {
      method: "PUT",
      body: JSON.stringify({
        content: {
          format: "markdown-lite",
          text: content,
        },
        expectedVersion,
      }),
    },
  );
  return data.canvas;
}

export async function getCanvasVersions(
  workspaceId: string,
  channelId: string,
  cursor?: string,
): Promise<CanvasHistoryResponseDto> {
  const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  return apiClient<CanvasHistoryResponseDto>(
    `/workspaces/${workspaceId}/channels/${channelId}/canvas/history${qs}`,
  );
}
