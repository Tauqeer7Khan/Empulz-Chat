import { apiClient } from "./api-client";

export interface GifItemDto {
  id: string;
  title: string;
  previewUrl: string;
  originalUrl: string;
  width: number;
  height: number;
}

export const gifKeys = {
  all: (workspaceId: string) => ["workspace", workspaceId, "gifs"] as const,
  trending: (workspaceId: string, limit = 20) =>
    ["workspace", workspaceId, "gifs", "trending", limit] as const,
  search: (workspaceId: string, query: string, limit = 20) =>
    ["workspace", workspaceId, "gifs", "search", query, limit] as const,
};

export async function getTrendingGifs(workspaceId: string, limit = 20): Promise<GifItemDto[]> {
  const res = await apiClient<{ gifs: GifItemDto[] }>(
    `/workspaces/${workspaceId}/gifs/trending?limit=${limit}`,
  );
  return res.gifs;
}

export async function searchGifs(
  workspaceId: string,
  query: string,
  limit = 20,
): Promise<GifItemDto[]> {
  const res = await apiClient<{ gifs: GifItemDto[] }>(
    `/workspaces/${workspaceId}/gifs/search?q=${encodeURIComponent(query)}&limit=${limit}`,
  );
  return res.gifs;
}
