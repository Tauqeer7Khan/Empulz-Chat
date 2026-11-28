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

function getStateBadgeClasses(state: string | null): string {
  const normalized = state?.toLowerCase() ?? "";
  if (normalized === "open") {
    return "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30";
  }
  if (normalized === "merged") {
    return "bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30";
  }
  return "bg-background text-muted border-border";
}

function truncateText(value: string, maxLength = 160): string {
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength - 1).trimEnd()}…`;
}

export function GitHubUnfurlCard({ unfurl }: { unfurl: MessageUnfurlDto }) {
  const safeUrl = getSafeExternalUrl(unfurl.url);
  const repoSlug = getRepoSlug(unfurl);
  const kindLabel = getKindLabel(unfurl);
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
      className="mt-1.5 max-w-xl rounded-lg border border-border border-l-4 border-l-primary/70 bg-surface px-3 py-2 text-xs shadow-xs"
    >
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
        <span className="font-semibold text-text">GitHub</span>
        {repoSlug && (
          <>
            <span aria-hidden="true">•</span>
            <span className="font-mono text-text/90">{repoSlug}</span>
          </>
        )}
        <span className="px-1.5 py-0.5 rounded bg-background border border-border text-[10px] font-medium text-text">
          {kindLabel}
        </span>
        {unfurl.state && (
          <span
            className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold capitalize ${getStateBadgeClasses(
              unfurl.state,
            )}`}
          >
            {unfurl.state}
          </span>
        )}
      </div>

      <div className="mt-1">
        {safeUrl ? (
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-semibold text-primary hover:underline break-words focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring rounded-xs"
          >
            {unfurl.title}
          </a>
        ) : (
          <span className="text-sm font-semibold text-text break-words">{unfurl.title}</span>
        )}
      </div>

      {summary && <p className="mt-1 text-xs text-muted line-clamp-2">{summary}</p>}

      {author && (
        <div className="mt-1 text-[11px] text-muted">
          by <span className="font-medium text-text">@{author}</span>
        </div>
      )}
    </article>
  );
}
