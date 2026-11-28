import {
  GitHubFetchError,
  GitHubFetchTimeoutError,
  NonAllowlistedHostError,
  readBoundedResponseText,
} from "./github-fetcher.js";

const ALLOWLISTED_GOOGLE_HOSTS = new Set(["www.googleapis.com", "oauth2.googleapis.com"]);
export const DEFAULT_GOOGLE_TIMEOUT_MS = 5_000;
export const MAX_GOOGLE_RESPONSE_BYTES = 256 * 1024; // 256 KiB

export class GoogleFetchError extends GitHubFetchError {
  constructor(message: string, status?: number) {
    super(message, status);
    this.name = "GoogleFetchError";
  }
}

export interface FetchGoogleJsonOptions {
  method?: "GET" | "POST";
  token?: string;
  headers?: Record<string, string>;
  body?: string | Record<string, unknown>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface GoogleFreeBusyResult {
  isBusy: boolean;
  nextBusyStart?: string;
  nextBusyEnd?: string;
}

/**
 * Validates that a target URL points strictly to allowlisted Google API hosts
 * without credentials, non-443 ports, or path traversal segments.
 */
export function assertAllowlistedGoogleApiUrl(rawUrl: string): URL {
  if (typeof rawUrl !== "string") {
    throw new NonAllowlistedHostError("Invalid URL");
  }

  const withoutSchemeAndAuth = rawUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/, "");
  const rawPath = withoutSchemeAndAuth.split(/[?#]/)[0] ?? "";
  for (const rawSeg of rawPath.split("/")) {
    let decodedRaw: string;
    try {
      decodedRaw = decodeURIComponent(rawSeg);
    } catch {
      throw new NonAllowlistedHostError("Malformed URL path encoding");
    }
    if (rawSeg === ".." || rawSeg === "." || decodedRaw === ".." || decodedRaw === ".") {
      throw new NonAllowlistedHostError("Path traversal segments are forbidden");
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new NonAllowlistedHostError("Invalid URL");
  }

  if (parsed.protocol !== "https:") {
    throw new NonAllowlistedHostError("Only https:// protocol is allowed for Google API fetches");
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new NonAllowlistedHostError("URL credentials are forbidden");
  }

  if (!ALLOWLISTED_GOOGLE_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new NonAllowlistedHostError(`Host '${parsed.hostname}' is not allowlisted`);
  }

  if (parsed.port !== "" && parsed.port !== "443") {
    throw new NonAllowlistedHostError(`Port '${parsed.port}' is not allowlisted`);
  }

  return parsed;
}

/**
 * Fetches JSON from allowlisted Google APIs with strict SSRF controls,
 * no HTTP redirects, 5s timeout, and a 256 KiB response size cap.
 */
export async function fetchGoogleJson<T = unknown>(
  rawUrl: string,
  options: FetchGoogleJsonOptions = {},
): Promise<T> {
  const url = assertAllowlistedGoogleApiUrl(rawUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GOOGLE_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_GOOGLE_RESPONSE_BYTES;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  const headers: Record<string, string> = {
    Accept: "application/json",
    "User-Agent": "EmpulzChat/1.0",
    ...options.headers,
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  let bodyStr: string | undefined;
  if (typeof options.body === "string") {
    bodyStr = options.body;
  } else if (options.body !== undefined) {
    bodyStr = JSON.stringify(options.body);
    if (!headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
  }

  let response: Response;
  try {
    response = await fetchFn(url.toString(), {
      method: options.method ?? "GET",
      headers,
      body: bodyStr,
      redirect: "error",
      signal: controller.signal,
    });
  } catch (err) {
    if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
      throw new GitHubFetchTimeoutError(timeoutMs);
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel?.();
    throw new NonAllowlistedHostError("HTTP redirects are forbidden for Google API fetches");
  }

  const bodyText = await readBoundedResponseText(response, maxBytes);

  if (!response.ok) {
    throw new GoogleFetchError(
      `Google API responded with status ${response.status}`,
      response.status,
    );
  }

  return (bodyText.trim() ? JSON.parse(bodyText) : {}) as T;
}

interface GoogleFreeBusyApiResponse {
  calendars?: {
    primary?: {
      busy?: Array<{ start?: string; end?: string }>;
      errors?: Array<{ domain?: string; reason?: string }>;
    };
  };
}

/**
 * Queries Google Calendar FreeBusy API for the user's primary calendar over [timeMin, timeMax].
 */
export async function checkGoogleFreeBusy(
  accessToken: string,
  timeMin: string,
  timeMax: string,
  options?: { fetchImpl?: typeof fetch; timeoutMs?: number },
): Promise<GoogleFreeBusyResult> {
  const payload = await fetchGoogleJson<GoogleFreeBusyApiResponse>(
    "https://www.googleapis.com/calendar/v3/freeBusy",
    {
      method: "POST",
      token: accessToken,
      body: {
        timeMin,
        timeMax,
        items: [{ id: "primary" }],
      },
      fetchImpl: options?.fetchImpl,
      timeoutMs: options?.timeoutMs,
    },
  );

  const rawIntervals = payload.calendars?.primary?.busy ?? [];
  const validIntervals = rawIntervals
    .filter(
      (b): b is { start: string; end: string } =>
        typeof b?.start === "string" &&
        typeof b?.end === "string" &&
        !Number.isNaN(Date.parse(b.start)) &&
        !Number.isNaN(Date.parse(b.end)),
    )
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));

  const first = validIntervals[0];
  if (!first) {
    return { isBusy: false };
  }

  return {
    isBusy: true,
    nextBusyStart: first.start,
    nextBusyEnd: first.end,
  };
}

export async function refreshGoogleAccessToken(
  refreshToken: string,
  clientId: string,
  clientSecret: string,
  fetchImpl?: typeof fetch,
): Promise<{ accessToken: string; expiresInSeconds?: number }> {
  const data = await fetchGoogleJson<{ access_token?: string; expires_in?: number }>(
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }).toString(),
      fetchImpl,
    },
  );

  if (!data.access_token) {
    throw new GoogleFetchError("Google refresh token exchange returned no access_token");
  }

  return {
    accessToken: data.access_token,
    expiresInSeconds: typeof data.expires_in === "number" ? data.expires_in : undefined,
  };
}
