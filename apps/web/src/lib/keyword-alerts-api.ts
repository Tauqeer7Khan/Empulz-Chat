import { apiClient } from "./api-client";

export interface KeywordAlertDto {
  id: string;
  userId: string;
  workspaceId: string;
  keyword: string;
  isCaseSensitive: boolean;
  createdAt: string;
}

export const keywordAlertKeys = {
  list: (workspaceId: string) => ["workspace", workspaceId, "keyword-alerts"] as const,
};

export async function listKeywordAlerts(workspaceId: string): Promise<KeywordAlertDto[]> {
  const data = await apiClient<{ items?: KeywordAlertDto[] }>(
    `/workspaces/${workspaceId}/keyword-alerts`,
  );
  return Array.isArray(data?.items) ? data.items : [];
}

export async function createKeywordAlert(
  workspaceId: string,
  keyword: string,
  isCaseSensitive = false,
): Promise<KeywordAlertDto> {
  const data = await apiClient<{ alert: KeywordAlertDto }>(
    `/workspaces/${workspaceId}/keyword-alerts`,
    {
      method: "POST",
      body: JSON.stringify({ keyword, isCaseSensitive }),
    },
  );
  return data.alert;
}

export async function deleteKeywordAlert(workspaceId: string, id: string): Promise<void> {
  await apiClient<{ ok: boolean }>(`/workspaces/${workspaceId}/keyword-alerts/${id}`, {
    method: "DELETE",
  });
}
