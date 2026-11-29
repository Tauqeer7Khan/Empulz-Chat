import type { Pool } from "pg";
import {
  MAX_UNFURLS_PER_MESSAGE,
  githubUnfurlJobSchema,
  type GitHubUnfurlJobPayload,
  type GitHubUnfurlTargetKind,
  type LinkUnfurlProvider,
  type MessageUnfurlDto,
} from "@empulz/shared";
import type { DatabaseDependency, ValkeyDependency } from "../app.js";
import { decryptOAuthToken } from "../crypto/token-crypto.js";
import { publishWorkspaceEvent, type EventLogger } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import { fetchGitHubJson } from "./github-fetcher.js";

const RESERVED_GITHUB_PATHS = new Set([
  "about",
  "account",
  "apps",
  "codespaces",
  "collections",
  "copilot",
  "dashboard",
  "enterprise",
  "events",
  "explore",
  "features",
  "followers",
  "following",
  "gist",
  "gists",
  "issues",
  "join",
  "login",
  "logout",
  "marketplace",
  "new",
  "notifications",
  "organizations",
  "orgs",
  "password_reset",
  "pricing",
  "pulls",
  "search",
  "security",
  "sessions",
  "settings",
  "signup",
  "site",
  "sponsors",
  "stars",
  "topics",
  "trending",
  "users",
]);

const OWNER_REGEX = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_REGEX = /^[A-Za-z0-9._-]+$/;
const URL_SCAN_REGEX = /https?:\/\/[^\s<>"'`)]+/gi;

export interface GitHubTarget {
  canonicalUrl: string;
  kind: GitHubUnfurlTargetKind;
  apiUrl: string;
  owner: string;
  repo: string;
  number?: number;
}

interface GitHubIssueApiResponse {
  title?: string;
  state?: string;
  draft?: boolean;
  merged?: boolean;
  merged_at?: string | null;
  pull_request?: unknown;
  user?: { login?: string | null } | null;
  labels?: Array<{ name?: string | null }>;
  comments?: number;
}

interface GitHubRepoApiResponse {
  full_name?: string;
  description?: string | null;
  private?: boolean;
  stargazers_count?: number;
  forks_count?: number;
  language?: string | null;
  default_branch?: string | null;
}

interface FetchedUnfurlData {
  url: string;
  kind: GitHubUnfurlTargetKind;
  title: string;
  subtitle: string | null;
  state: string | null;
  metadata: Record<string, unknown>;
}

export interface UnfurlLogger extends EventLogger {
  warn?: (obj: unknown, msg: string) => void;
}

export interface ProcessGitHubUnfurlDeps {
  db: Pool | DatabaseDependency;
  valkey: ValkeyDependency;
  encryptionKey?: string;
  fetchImpl?: typeof fetch;
  logger?: UnfurlLogger;
}

function stripTrailingPunctuation(raw: string): string {
  return raw.replace(/[.,;:!?'"`]+$/, "");
}

/**
 * Parses a single URL into a canonical GitHub issue, PR, or repository target.
 */
export function parseGitHubTargetUrl(rawUrl: string): GitHubTarget | null {
  const cleaned = stripTrailingPunctuation(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" || parsed.hostname.toLowerCase() !== "github.com") {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return null;
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    return null;
  }

  const segments = parsed.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
  if (segments.length < 2) {
    return null;
  }

  const [owner, rawRepo] = segments;
  if (!owner || !rawRepo) {
    return null;
  }
  if (RESERVED_GITHUB_PATHS.has(owner.toLowerCase())) {
    return null;
  }
  if (!OWNER_REGEX.test(owner)) {
    return null;
  }

  const repo = rawRepo.endsWith(".git") ? rawRepo.slice(0, -4) : rawRepo;
  if (!repo || repo === "." || repo === ".." || !REPO_REGEX.test(repo)) {
    return null;
  }

  if (segments.length >= 4 && segments[2] === "issues" && /^\d+$/.test(segments[3] ?? "")) {
    const num = Number.parseInt(segments[3]!, 10);
    if (!Number.isSafeInteger(num) || num <= 0) return null;
    return {
      canonicalUrl: `https://github.com/${owner}/${repo}/issues/${num}`,
      kind: "github_issue",
      apiUrl: `https://api.github.com/repos/${owner}/${repo}/issues/${num}`,
      owner,
      repo,
      number: num,
    };
  }

  if (segments.length >= 4 && segments[2] === "pull" && /^\d+$/.test(segments[3] ?? "")) {
    const num = Number.parseInt(segments[3]!, 10);
    if (!Number.isSafeInteger(num) || num <= 0) return null;
    return {
      canonicalUrl: `https://github.com/${owner}/${repo}/pull/${num}`,
      kind: "github_pr",
      apiUrl: `https://api.github.com/repos/${owner}/${repo}/pulls/${num}`,
      owner,
      repo,
      number: num,
    };
  }

  if (segments.length === 2) {
    return {
      canonicalUrl: `https://github.com/${owner}/${repo}`,
      kind: "github_repo",
      apiUrl: `https://api.github.com/repos/${owner}/${repo}`,
      owner,
      repo,
    };
  }

  return null;
}

/**
 * Extracts up to `limit` distinct canonical GitHub targets from message text.
 */
export function extractGitHubTargets(
  body: string,
  limit = MAX_UNFURLS_PER_MESSAGE,
): GitHubTarget[] {
  if (!body || limit <= 0) return [];

  const matches = body.match(URL_SCAN_REGEX);
  if (!matches) return [];

  const seen = new Set<string>();
  const targets: GitHubTarget[] = [];

  for (const raw of matches) {
    const target = parseGitHubTargetUrl(raw);
    if (!target || seen.has(target.canonicalUrl)) {
      continue;
    }
    seen.add(target.canonicalUrl);
    targets.push(target);
    if (targets.length >= limit) {
      break;
    }
  }

  return targets;
}

function normalizePrState(data: GitHubIssueApiResponse): string {
  if (data.merged || data.merged_at) {
    return "merged";
  }
  if (data.draft && data.state === "open") {
    return "draft";
  }
  return data.state ?? "open";
}

async function fetchTargetMetadata(
  target: GitHubTarget,
  options: { token?: string; fetchImpl?: typeof fetch },
): Promise<FetchedUnfurlData> {
  if (target.kind === "github_issue" || target.kind === "github_pr") {
    const payload = await fetchGitHubJson<GitHubIssueApiResponse>(target.apiUrl, options);
    const resolvedKind: GitHubUnfurlTargetKind =
      target.kind === "github_pr" || payload.pull_request ? "github_pr" : "github_issue";
    const state =
      resolvedKind === "github_pr" ? normalizePrState(payload) : (payload.state ?? "open");
    const labels = Array.isArray(payload.labels)
      ? payload.labels.map((l) => l.name).filter((n): n is string => Boolean(n))
      : [];

    return {
      url: target.canonicalUrl,
      kind: resolvedKind,
      title: payload.title || `${target.owner}/${target.repo} #${target.number}`,
      subtitle: `${target.owner}/${target.repo} #${target.number}`,
      state,
      metadata: {
        owner: target.owner,
        repo: target.repo,
        number: target.number,
        author: payload.user?.login ?? null,
        labels: labels.slice(0, 5),
      },
    };
  }

  const repoPayload = await fetchGitHubJson<GitHubRepoApiResponse>(target.apiUrl, options);
  return {
    url: target.canonicalUrl,
    kind: "github_repo",
    title: repoPayload.full_name || `${target.owner}/${target.repo}`,
    subtitle: repoPayload.description ?? null,
    state: repoPayload.private ? "private" : "public",
    metadata: {
      owner: target.owner,
      repo: target.repo,
      stars: typeof repoPayload.stargazers_count === "number" ? repoPayload.stargazers_count : 0,
      forks: typeof repoPayload.forks_count === "number" ? repoPayload.forks_count : 0,
      language: repoPayload.language ?? null,
      defaultBranch: repoPayload.default_branch ?? null,
    },
  };
}

interface UnfurlDbRow {
  id: string;
  message_id: string;
  url: string;
  provider?: LinkUnfurlProvider;
  kind: MessageUnfurlDto["kind"];
  title: string;
  subtitle: string | null;
  state: string | null;
  metadata: Record<string, unknown>;
  fetched_at: Date | string;
}

function mapUnfurlRow(row: UnfurlDbRow): MessageUnfurlDto {
  return {
    id: row.id,
    messageId: row.message_id,
    url: row.url,
    provider: row.provider ?? "github",
    kind: row.kind,
    title: row.title,
    subtitle: row.subtitle,
    state: row.state,
    metadata: row.metadata ?? {},
    fetchedAt: row.fetched_at instanceof Date ? row.fetched_at.toISOString() : row.fetched_at,
  };
}

/**
 * Fetches GitHub metadata for queued URLs, persists unfurls under RLS,
 * and broadcasts a `message.unfurl` workspace event.
 */
export async function processGitHubUnfurlJob(
  rawPayload: GitHubUnfurlJobPayload,
  deps: ProcessGitHubUnfurlDeps,
): Promise<MessageUnfurlDto[]> {
  const payload = githubUnfurlJobSchema.parse(rawPayload);
  const targets = payload.urls
    .map((url) => parseGitHubTargetUrl(url))
    .filter((t): t is GitHubTarget => t !== null)
    .slice(0, MAX_UNFURLS_PER_MESSAGE);

  if (targets.length === 0) {
    return [];
  }

  const pool = deps.db as Pool;

  // Read message validity and author's optional encrypted GitHub token inside a short transaction
  const preflight = await withTenantContext(
    pool,
    { workspaceId: payload.workspaceId, userId: payload.authorId },
    async (_tx, client) => {
      const msgRes = await client.query<{ id: string }>(
        `SELECT id
         FROM messages
         WHERE id = $1 AND channel_id = $2 AND deleted_at IS NULL`,
        [payload.messageId, payload.channelId],
      );
      if (msgRes.rows.length === 0) {
        return { skip: true as const };
      }

      let token: string | undefined;
      if (deps.encryptionKey) {
        const oauthRes = await client.query<{ access_token_ciphertext: string }>(
          `SELECT access_token_ciphertext
           FROM oauth_connections
           WHERE workspace_id = $1 AND user_id = $2 AND provider = 'github'
           LIMIT 1`,
          [payload.workspaceId, payload.authorId],
        );
        const ciphertext = oauthRes.rows[0]?.access_token_ciphertext;
        if (ciphertext) {
          try {
            token = decryptOAuthToken(ciphertext, deps.encryptionKey, {
              workspaceId: payload.workspaceId,
              userId: payload.authorId,
              provider: "github",
            });
          } catch (err) {
            deps.logger?.warn?.(
              { errName: err instanceof Error ? err.name : "Error", userId: payload.authorId },
              "Failed to decrypt author GitHub OAuth token; falling back to unauthenticated fetch",
            );
          }
        }
      }

      return { skip: false as const, token };
    },
  );

  if (preflight.skip) {
    return [];
  }

  // Network fetches happen strictly outside any DB transaction
  const settled = await Promise.allSettled(
    targets.map((target) =>
      fetchTargetMetadata(target, {
        token: preflight.token,
        fetchImpl: deps.fetchImpl,
      }),
    ),
  );

  const succeeded: FetchedUnfurlData[] = [];
  for (let i = 0; i < settled.length; i++) {
    const outcome = settled[i]!;
    if (outcome.status === "fulfilled") {
      succeeded.push(outcome.value);
    } else {
      deps.logger?.warn?.(
        {
          url: targets[i]?.canonicalUrl,
          reason: outcome.reason instanceof Error ? outcome.reason.message : "Unknown error",
        },
        "GitHub unfurl fetch failed for target URL",
      );
    }
  }

  if (succeeded.length === 0) {
    return [];
  }

  const persistedUnfurls = await withTenantContext(
    pool,
    { workspaceId: payload.workspaceId, userId: payload.authorId },
    async (_tx, client) => {
      const msgStillActive = await client.query<{ id: string }>(
        `SELECT id FROM messages WHERE id = $1 AND channel_id = $2 AND deleted_at IS NULL`,
        [payload.messageId, payload.channelId],
      );
      if (msgStillActive.rows.length === 0) {
        return [] as MessageUnfurlDto[];
      }

      for (const item of succeeded) {
        await client.query(
          `INSERT INTO link_unfurls (
             message_id, channel_id, workspace_id, url, provider, kind, title, subtitle, state, metadata
           ) VALUES ($1, $2, $3, $4, 'github', $5, $6, $7, $8, $9::jsonb)
           ON CONFLICT (message_id, url)
           DO UPDATE SET
             provider = 'github',
             kind = EXCLUDED.kind,
             title = EXCLUDED.title,
             subtitle = EXCLUDED.subtitle,
             state = EXCLUDED.state,
             metadata = EXCLUDED.metadata,
             fetched_at = now()`,
          [
            payload.messageId,
            payload.channelId,
            payload.workspaceId,
            item.url,
            item.kind,
            item.title,
            item.subtitle,
            item.state,
            JSON.stringify(item.metadata),
          ],
        );
      }

      const rowsRes = await client.query<UnfurlDbRow>(
        `SELECT id, message_id, url, provider, kind, title, subtitle, state, metadata, fetched_at
         FROM link_unfurls
         WHERE message_id = $1
         ORDER BY fetched_at ASC, id ASC`,
        [payload.messageId],
      );

      return rowsRes.rows.map(mapUnfurlRow);
    },
  );

  if (persistedUnfurls.length > 0) {
    await publishWorkspaceEvent(
      deps.valkey,
      {
        type: "message.unfurl",
        workspaceId: payload.workspaceId,
        channelId: payload.channelId,
        data: {
          messageId: payload.messageId,
          unfurls: persistedUnfurls,
        },
      },
      deps.logger,
    );
  }

  return persistedUnfurls;
}
