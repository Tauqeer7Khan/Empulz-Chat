function trimTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, "");
}

function resolveApiBaseUrl(): string {
  const raw = import.meta.env.VITE_API_URL?.trim();
  if (!raw) return "/api/v1";
  const cleaned = trimTrailingSlashes(raw);
  if (cleaned === "/api") return "/api/v1";
  return cleaned.endsWith("/api/v1") ? cleaned : `${cleaned}/api/v1`;
}

function resolveHealthBaseUrl(): string {
  const raw = import.meta.env.VITE_API_URL?.trim();
  if (!raw) return "/api";
  const cleaned = trimTrailingSlashes(raw);
  if (cleaned === "/api/v1" || cleaned === "/api") return "/api";
  return cleaned.endsWith("/api/v1") ? cleaned.slice(0, -"/api/v1".length) : cleaned;
}

export const API_BASE_URL = resolveApiBaseUrl();
export const HEALTH_BASE_URL = resolveHealthBaseUrl();

export function getWsBaseUrl(): string {
  const raw = import.meta.env.VITE_WS_URL?.trim();
  const protocol =
    typeof window !== "undefined" && window.location.protocol === "https:" ? "wss:" : "ws:";
  const host =
    typeof window !== "undefined" && window.location.host ? window.location.host : "localhost:5173";
  if (raw) {
    const cleaned = trimTrailingSlashes(raw);
    if (cleaned.startsWith("ws://") || cleaned.startsWith("wss://")) {
      return cleaned;
    }
    if (cleaned.startsWith("https://")) {
      return `wss://${cleaned.slice("https://".length)}`;
    }
    if (cleaned.startsWith("http://")) {
      return `ws://${cleaned.slice("http://".length)}`;
    }
    if (cleaned.startsWith("/")) {
      return `${protocol}//${host}${cleaned}`;
    }
    return cleaned;
  }
  return `${protocol}//${host}/api/ws`;
}

export const WS_BASE_URL = getWsBaseUrl();
