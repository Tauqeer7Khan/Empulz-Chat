import { CircleDot, GitMerge, GitPullRequest } from "lucide-react";
import type { MessageUnfurlDto } from "@empulz/shared";

function getSafeExternalUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function getRepoSlug(unfurl: MessageUnfurlDto): string | null {
  const owner = typeof unfurl.metadata?.owner === "string" ? unfurl.metadata.owner : null;
  const repo = typeof unfurl.metadata?.repo === "string" ? unfurl.metadata.repo : null;
  if (owner && repo) {
    return `${owner}/${repo}`;
  }
  try {
    const segments = new URL(unfurl.url).pathname.split("/").filter(Boolean);
    if (segments.length >= 2) {
      return `${segments[0]}/${segments[1]}`;
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

function getKindLabel(unfurl: MessageUnfurlDto): string {
  const rawNum = unfurl.metadata?.number;
  const num = typeof rawNum === "number" || typeof rawNum === "string" ? `#${rawNum}` : null;

  if (unfurl.kind === "github_issue") {
    return num ? `Issue ${num}` : "Issue";
  }
  if (unfurl.kind === "github_pr") {
    return num ? `PR ${num}` : "PR";
  }
  return "Repository";
}

function getStateStyles(state: string | null): {
  badge: string;
  border: string;
  icon: typeof GitPullRequest;
  iconClass: string;
} {
  const normalized = state?.toLowerCase() ?? "";
  if (normalized === "merged") {
    return {
      badge: "bg-purple-500/15 text-purple-600 dark:text-purple-300 border-purple-500/30",
      border: "border-l-purple-500",
      icon: GitMerge,
      iconClass: "text-purple-400",
    };
  }
  if (normalized === "open") {
    return {
      badge: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
      border: "border-l-emerald-500",
      icon: GitPullRequest,
      iconClass: "text-emerald-400",
    };
  }
  if (normalized === "closed") {
    return {
      badge: "bg-rose-500/15 text-rose-600 dark:text-rose-300 border-rose-500/30",
      border: "border-l-rose-500",
      icon: CircleDot,
      iconClass: "text-rose-400",
    };
  }
  return {
    badge: "bg-[var(--bg-canvas)] text-[var(--text-secondary)] border-[var(--border-hairline)]",
    border: "border-l-indigo-500",
    icon: CircleDot,
    iconClass: "text-indigo-400",
  };
}

function truncateText(value: string, maxLength = 160): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1).trimEnd()}…`;
}

export function GitHubUnfurlCard({ unfurl }: { unfurl: MessageUnfurlDto }) {
  const safeUrl = getSafeExternalUrl(unfurl.url);
  const repoSlug = getRepoSlug(unfurl);
  const kindLabel = getKindLabel(unfurl);
  const stateStyles = getStateStyles(unfurl.state);
  const StateIcon = stateStyles.icon;
  const author =
    typeof unfurl.metadata?.author === "string" && unfurl.metadata.author.length > 0
      ? unfurl.metadata.author
      : null;

  const rawSummary =
    typeof unfurl.metadata?.summary === "string"
      ? unfurl.metadata.summary
      : unfurl.kind === "github_repo"
        ? unfurl.subtitle
        : null;
  const summary = rawSummary ? truncateText(rawSummary) : null;

  return (
    <article
      data-testid="github-unfurl-card"
      className={`mt-2 max-w-2xl rounded-lg border border-[var(--border-hairline)] border-l-4 ${stateStyles.border} bg-[var(--bg-elevated)] p-3.5 text-xs shadow-xs`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="px-1.5 py-0.5 rounded bg-white/[0.04] border border-[var(--border-hairline)] font-semibold text-[var(--text-primary)]">
            GitHub
          </span>
          {repoSlug && (
            <span className="font-mono font-semibold text-[var(--text-secondary)]">{repoSlug}</span>
          )}
          <span className="px-2 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-hairline)] font-mono text-[10.5px] font-medium text-[var(--text-primary)]">
            {kindLabel}
          </span>
          {unfurl.state && (
            <span
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold capitalize border ${stateStyles.badge}`}
            >
              <StateIcon className={`h-3 w-3 ${stateStyles.iconClass}`} />
              <span>{unfurl.state}</span>
            </span>
          )}
        </div>
      </div>

      <div className="mt-1.5">
        {safeUrl ? (
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[13.5px] font-semibold text-indigo-400 hover:text-indigo-300 hover:underline break-words focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-xs"
          >
            {unfurl.title}
          </a>
        ) : (
          <span className="text-[13.5px] font-semibold text-[var(--text-primary)] break-words">
            {unfurl.title}
          </span>
        )}
      </div>

      {summary && (
        <p className="mt-1 text-[12.5px] text-[var(--text-secondary)] leading-relaxed line-clamp-2">
          {summary}
        </p>
      )}

      {author && (
        <div className="mt-2 pt-2 border-t border-[var(--border-hairline)] flex items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
          <span className="h-4 w-4 rounded bg-indigo-500/20 text-indigo-400 font-mono text-[9px] font-bold flex items-center justify-center uppercase">
            {author[0] ?? "G"}
          </span>
          <span>
            by <span className="font-mono font-medium text-[var(--text-primary)]">@{author}</span>
          </span>
        </div>
      )}
    </article>
  );
}
