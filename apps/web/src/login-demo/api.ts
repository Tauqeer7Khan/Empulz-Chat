import { apiClient } from "../lib/api-client";
import type { AuthUser } from "../stores/auth";

export interface LoginDemoAccountSummary {
  label: string;
  description: string;
}

export interface LoginDemoStatusResponse {
  enabled: true;
  account: LoginDemoAccountSummary;
}

export interface LoginDemoLoginResponse {
  accessToken: string;
  user: AuthUser;
}

export async function fetchLoginDemoStatus(
  signal?: AbortSignal,
): Promise<LoginDemoStatusResponse | null> {
  try {
    const data = await apiClient<LoginDemoStatusResponse>("/login-demo/status", {
      method: "GET",
      signal,
    });
    if (data && data.enabled === true && data.account) {
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

export async function loginWithDemoAccount(): Promise<LoginDemoLoginResponse> {
  return apiClient<LoginDemoLoginResponse>("/login-demo/login", {
    method: "POST",
  });
}
