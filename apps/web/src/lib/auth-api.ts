import { apiClient } from "./api-client";

export interface VerificationActionResponse {
  ok: boolean;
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
