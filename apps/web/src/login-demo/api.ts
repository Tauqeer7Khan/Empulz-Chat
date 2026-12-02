import { apiClient } from "../lib/api-client";
import type { AuthUser } from "../stores/auth";

export type LoginDemoRoleKey = "owner" | "admin" | "moderator" | "member";

export interface LoginDemoRoleSummary {
  key: LoginDemoRoleKey;
  label: string;
  description: string;
}

export interface LoginDemoStatusResponse {
  enabled: true;
  roles: LoginDemoRoleSummary[];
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
    if (data && data.enabled === true && Array.isArray(data.roles)) {
      return data;
    }
    return null;
  } catch {
    return null;
  }
}

export async function loginWithDemoRole(role: LoginDemoRoleKey): Promise<LoginDemoLoginResponse> {
  return apiClient<LoginDemoLoginResponse>("/login-demo/login", {
    method: "POST",
    body: JSON.stringify({ role }),
  });
}
