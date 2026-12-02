import { useAuthStore } from "../stores/auth";
import { API_BASE_URL, HEALTH_BASE_URL } from "./env";

const API_BASE = API_BASE_URL;

export interface HealthResponse {
  status: string;
}

export interface ReadyResponse {
  status: string;
  database: string;
  valkey: string;
}

export class ApiError extends Error {
  statusCode: number;
  code: string;
  requestId?: string;
  retryAfter?: number;

  constructor(
    message: string,
    statusCode: number,
    code: string,
    requestId?: string,
    retryAfter?: number,
  ) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
    this.requestId = requestId;
    this.retryAfter = retryAfter;
  }
}

export async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch(`${HEALTH_BASE_URL}/health`, { credentials: "include" });
  if (!res.ok) {
    throw new Error(`Health check failed: HTTP ${res.status}`);
  }
  return res.json();
}

export async function fetchReady(): Promise<ReadyResponse> {
  const res = await fetch(`${HEALTH_BASE_URL}/ready`, { credentials: "include" });
  if (!res.ok) {
    let message = `Readiness check failed: HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data?.error?.message) {
        message = data.error.message;
      }
    } catch {
      // ignore non-json
    }
    throw new Error(message);
  }
  return res.json();
}

// Single-flight refresh promise tracking concurrent 401s
let singleFlightRefreshPromise: Promise<string | null> | null = null;

export async function requestTokenRefresh(): Promise<string | null> {
  if (singleFlightRefreshPromise) {
    return singleFlightRefreshPromise;
  }

  singleFlightRefreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
      });

      if (!res.ok) {
        return null;
      }

      const data = await res.json();
      const newToken = data.accessToken;
      if (typeof newToken === "string" && newToken.length > 0) {
        useAuthStore.getState().setAccessToken(newToken);
        return newToken;
      }
      return null;
    } catch {
      return null;
    } finally {
      singleFlightRefreshPromise = null;
    }
  })();

  return singleFlightRefreshPromise;
}

export function handleRefreshFailure(): void {
  useAuthStore.getState().clearAuth();
  if (typeof window !== "undefined") {
    const currentPath = window.location.pathname + window.location.search;
    const safeNext =
      currentPath.startsWith("/") && !currentPath.startsWith("//") && !currentPath.includes(":")
        ? currentPath
        : "/";
    const targetUrl = safeNext === "/" ? "/login" : `/login?next=${encodeURIComponent(safeNext)}`;
    if (window.location.pathname !== "/login" && window.location.pathname !== "/signup") {
      window.location.href = targetUrl;
    }
  }
}

async function parseApiError(res: Response): Promise<ApiError> {
  let message = `Request failed with status ${res.status}`;
  let code = "UNKNOWN_ERROR";
  let requestId: string | undefined;

  const retryAfterHeader = res.headers.get("retry-after");
  const retryAfter = retryAfterHeader ? Number(retryAfterHeader) : undefined;

  try {
    const data = await res.json();
    if (data?.error) {
      if (typeof data.error.message === "string") {
        message = data.error.message;
      }
      if (typeof data.error.code === "string") {
        code = data.error.code;
      }
      if (typeof data.error.requestId === "string") {
        requestId = data.error.requestId;
      }
    }
  } catch {
    // Non-JSON body
  }

  return new ApiError(message, res.status, code, requestId, retryAfter);
}

export async function apiClient<T>(
  endpoint: string,
  options?: RequestInit,
  isRetry = false,
): Promise<T> {
  const url = endpoint.startsWith("http")
    ? endpoint
    : `${API_BASE}${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}`;

  const token = useAuthStore.getState().accessToken;

  const headers = new Headers(options?.headers);
  if (options?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(url, {
    credentials: "include",
    ...options,
    headers,
  });

  // Handle 401 retry only for authenticated requests (not login or refresh)
  if (
    res.status === 401 &&
    !isRetry &&
    !endpoint.includes("/auth/login") &&
    !endpoint.includes("/auth/refresh") &&
    !endpoint.includes("/auth/signup")
  ) {
    const newToken = await requestTokenRefresh();
    if (newToken) {
      return apiClient<T>(endpoint, options, true);
    } else {
      handleRefreshFailure();
      throw await parseApiError(res);
    }
  }

  if (!res.ok) {
    throw await parseApiError(res);
  }

  return res.json() as Promise<T>;
}
