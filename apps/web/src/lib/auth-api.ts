import { apiClient } from "./api-client";

export interface VerificationActionResponse {
  ok: boolean;
  message: string;
}

export interface ActiveSessionDto {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  lastActiveAt: string;
  isCurrent: boolean;
}

export interface RevokeOtherSessionsResponse {
  ok: boolean;
  revokedCount: number;
  message: string;
}

export async function requestEmailVerification(
  email?: string,
): Promise<VerificationActionResponse> {
  return apiClient<VerificationActionResponse>("/auth/verify-email/request", {
    method: "POST",
    body: JSON.stringify(email ? { email } : {}),
  });
}

export async function confirmEmailVerification(token: string): Promise<VerificationActionResponse> {
  return apiClient<VerificationActionResponse>("/auth/verify-email/confirm", {
    method: "POST",
    body: JSON.stringify({ token }),
  });
}

export async function requestPasswordReset(email: string): Promise<VerificationActionResponse> {
  return apiClient<VerificationActionResponse>("/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function confirmPasswordReset(
  token: string,
  newPassword: string,
): Promise<VerificationActionResponse> {
  return apiClient<VerificationActionResponse>("/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ token, newPassword }),
  });
}

export async function fetchActiveSessions(): Promise<ActiveSessionDto[]> {
  const data = await apiClient<{ sessions: ActiveSessionDto[] }>("/auth/sessions", {
    method: "GET",
  });
  return data.sessions;
}

export async function revokeSession(id: string): Promise<VerificationActionResponse> {
  return apiClient<VerificationActionResponse>(`/auth/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function revokeOtherSessions(): Promise<RevokeOtherSessionsResponse> {
  return apiClient<RevokeOtherSessionsResponse>("/auth/sessions/other", {
    method: "DELETE",
  });
}

export async function changePassword(input: {
  currentPassword: string;
  newPassword: string;
  revokeOtherSessions?: boolean;
}): Promise<VerificationActionResponse> {
  return apiClient<VerificationActionResponse>("/auth/change-password", {
    method: "POST",
    body: JSON.stringify(input),
  });
}
