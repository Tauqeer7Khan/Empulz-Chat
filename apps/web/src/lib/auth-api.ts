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
