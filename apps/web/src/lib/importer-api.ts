import { useAuthStore } from "../stores/auth";
import { apiClient, ApiError, requestTokenRefresh } from "./api-client";
import { API_BASE_URL } from "./env";

export type ImportSourceType = "slack" | "pumble";
export type ImportJobStatus = "pending" | "processing" | "completed" | "failed";

export interface WorkspaceImportJobDto {
  id: string;
  workspaceId: string;
  sourceType: ImportSourceType;
  status: ImportJobStatus;
  totalChannels: number;
  totalMessages: number;
  totalUsers: number;
  importedChannels: number;
  importedMessages: number;
  importedUsers: number;
  errorMessage: string | null;
  fileStorageKey: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export const importerKeys = {
  all: (workspaceId: string) => ["workspace", workspaceId, "importer"] as const,
  jobs: (workspaceId: string) => ["workspace", workspaceId, "importer", "jobs"] as const,
  job: (workspaceId: string, jobId: string) =>
    ["workspace", workspaceId, "importer", "jobs", jobId] as const,
};

export const IMPORTER_POLL_INTERVAL_MS = 2_000;

export async function listImportJobs(workspaceId: string): Promise<WorkspaceImportJobDto[]> {
  const res = await apiClient<{ jobs: WorkspaceImportJobDto[] }>(
    `/workspaces/${workspaceId}/importer/jobs`,
  );
  return res.jobs;
}

export async function getImportJob(
  workspaceId: string,
  jobId: string,
): Promise<WorkspaceImportJobDto> {
  const res = await apiClient<{ job: WorkspaceImportJobDto }>(
    `/workspaces/${workspaceId}/importer/jobs/${jobId}`,
  );
  return res.job;
}

export async function startImportJob(
  workspaceId: string,
  formData: FormData,
  isRetry = false,
): Promise<WorkspaceImportJobDto> {
  const token = useAuthStore.getState().accessToken;
  const headers = new Headers();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(`${API_BASE_URL}/workspaces/${workspaceId}/importer/jobs`, {
    method: "POST",
    credentials: "include",
    headers,
    body: formData,
  });

  if (res.status === 401 && !isRetry) {
    const newToken = await requestTokenRefresh();
    if (newToken) {
      return startImportJob(workspaceId, formData, true);
    }
  }

  if (!res.ok) {
    let message = `Import upload failed (HTTP ${res.status})`;
    let code = "IMPORT_UPLOAD_FAILED";
    try {
      const data = await res.json();
      if (typeof data?.error?.message === "string") message = data.error.message;
      if (typeof data?.error?.code === "string") code = data.error.code;
    } catch {
      // ignore non-json
    }
    throw new ApiError(message, res.status, code);
  }

  const data = (await res.json()) as { job: WorkspaceImportJobDto };
  return data.job;
}
