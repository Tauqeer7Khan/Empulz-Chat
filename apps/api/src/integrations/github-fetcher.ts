export const GITHUB_API_HOST = "api.github.com" as const;
export const DEFAULT_GITHUB_TIMEOUT_MS = 5_000;
export const MAX_GITHUB_RESPONSE_BYTES = 256 * 1024; // 256 KiB

export class NonAllowlistedHostError extends Error {
  readonly code = "NON_ALLOWLISTED_HOST";
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = "NonAllowlistedHostError";
  }
}

export class GitHubFetchError extends Error {
  readonly code = "GITHUB_FETCH_ERROR";
  readonly status?: number;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "GitHubFetchError";
    this.status = status;
  }
}

export class GitHubFetchTimeoutError extends GitHubFetchError {
  constructor(timeoutMs: number) {
    super(`GitHub API request timed out after ${timeoutMs}ms`);
    this.name = "GitHubFetchTimeoutError";
  }
}

export class GitHubFetchSizeError extends GitHubFetchError {
  constructor(maxBytes: number) {
    super(`GitHub API response exceeded ${maxBytes} bytes`);
    this.name = "GitHubFetchSizeError";
  }
}

export interface FetchGitHubJsonOptions {
  token?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

/**
 * Validates that the target URL points strictly to https://api.github.com
 * without credentials, non-443 ports, or path traversal segments.
 */
export function assertAllowlistedGitHubApiUrl(rawUrl: string): URL {
  if (typeof rawUrl !== "string") {
    throw new NonAllowlistedHostError("Invalid URL");
  }

  // Reject dot/traversal segments in the raw URL before WHATWG `new URL()` normalizes `..` away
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
    throw new NonAllowlistedHostError("Only https:// protocol is allowed for GitHub API fetches");
  }

  if (parsed.username !== "" || parsed.password !== "") {
    throw new NonAllowlistedHostError("URL credentials are forbidden");
  }

  if (parsed.hostname.toLowerCase() !== GITHUB_API_HOST) {
    throw new NonAllowlistedHostError(`Host '${parsed.hostname}' is not allowlisted`);
  }

  if (parsed.port !== "" && parsed.port !== "443") {
    throw new NonAllowlistedHostError(`Port '${parsed.port}' is not allowlisted`);
  }

  const segments = parsed.pathname.split("/");
  for (const segment of segments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new NonAllowlistedHostError("Malformed URL path encoding");
    }
    if (decoded === ".." || decoded === "." || segment === ".." || segment === ".") {
      throw new NonAllowlistedHostError("Path traversal segments are forbidden");
    }
  }

  return parsed;
}

export async function readBoundedResponseText(
  response: Response,
  maxBytes: number,
): Promise<string> {
  const contentLengthHeader = response.headers?.get?.("content-length");
  if (contentLengthHeader) {
    const declaredBytes = Number(contentLengthHeader);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      await response.body?.cancel?.();
      throw new GitHubFetchSizeError(maxBytes);
    }
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          throw new GitHubFetchSizeError(maxBytes);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock?.();
    }

    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8").decode(combined);
  }

  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new GitHubFetchSizeError(maxBytes);
  }
  return text;
}

/**
 * Fetches JSON from https://api.github.com with strict SSRF controls,
 * no HTTP redirects, 5s timeout, and a 256 KiB response size cap.
 */
export async function fetchGitHubJson<T = unknown>(
  rawUrl: string,
  options: FetchGitHubJsonOptions = {},
): Promise<T> {
  const url = assertAllowlistedGitHubApiUrl(rawUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_GITHUB_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_GITHUB_RESPONSE_BYTES;

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "EmpulzChat/1.0",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  let response: Response;
  try {
    response = await fetchFn(url.toString(), {
      method: "GET",
      headers,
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
    throw new NonAllowlistedHostError("HTTP redirects are forbidden for GitHub API fetches");
  }

  const bodyText = await readBoundedResponseText(response, maxBytes);

  if (!response.ok) {
    throw new GitHubFetchError(
      `GitHub API responded with status ${response.status}`,
      response.status,
    );
  }

  return JSON.parse(bodyText) as T;
}

export interface GitHubRepoActivityItem {
  url: string;
  owner: string;
  repo: string;
  kind: "issue" | "pr";
  number: number;
  title: string;
  state: "open" | "closed" | "merged";
  author: string | null;
  updatedAt: string;
}

interface GitHubRepoIssueListItem {
  number?: number;
  title?: string;
  state?: string;
  html_url?: string;
  updated_at?: string;
  created_at?: string;
  user?: { login?: string | null } | null;
  pull_request?: { merged_at?: string | null } | null;
}

const VALID_REPO_SEGMENT_REGEX = /^[A-Za-z0-9_.-]+$/;

/**
 * Fetches up to 3 recently updated issues/PRs for `owner/repo` using the
 * SSRF-allowlisted `fetchGitHubJson` client.
 */
export async function fetchGitHubRepoActivity(
  owner: string,
  repo: string,
  tokenOrOptions?: string | FetchGitHubJsonOptions,
): Promise<GitHubRepoActivityItem[]> {
  if (
    !VALID_REPO_SEGMENT_REGEX.test(owner) ||
    !VALID_REPO_SEGMENT_REGEX.test(repo) ||
    owner === "." ||
    owner === ".." ||
    repo === "." ||
    repo === ".."
  ) {
    throw new NonAllowlistedHostError("Invalid repository owner or name");
  }

  const options: FetchGitHubJsonOptions =
    typeof tokenOrOptions === "string" ? { token: tokenOrOptions } : (tokenOrOptions ?? {});

  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/issues?state=all&per_page=3&sort=updated`;
  const rawList = await fetchGitHubJson<GitHubRepoIssueListItem[]>(apiUrl, options);

  if (!Array.isArray(rawList)) {
    return [];
  }

  return rawList.slice(0, 3).flatMap((item): GitHubRepoActivityItem[] => {
    if (typeof item.number !== "number" || !Number.isSafeInteger(item.number) || item.number <= 0) {
      return [];
    }
    const kind: "issue" | "pr" = item.pull_request ? "pr" : "issue";
    const canonicalUrl = `https://github.com/${owner}/${repo}/${kind === "pr" ? "pull" : "issues"}/${item.number}`;
    const state: "open" | "closed" | "merged" =
      kind === "pr" && item.pull_request?.merged_at
        ? "merged"
        : item.state === "closed"
          ? "closed"
          : "open";

    return [
      {
        url: canonicalUrl,
        owner,
        repo,
        kind,
        number: item.number,
        title: item.title?.trim() || `${owner}/${repo} #${item.number}`,
        state,
        author: item.user?.login ?? null,
        updatedAt: item.updated_at ?? item.created_at ?? new Date().toISOString(),
      },
    ];
  });
}
