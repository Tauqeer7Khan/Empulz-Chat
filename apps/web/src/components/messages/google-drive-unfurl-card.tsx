import { ExternalLink, FileText, HardDrive, Presentation, Table2 } from "lucide-react";
import type { MessageUnfurlDto } from "@empulz/shared";

function getSafeExternalUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string" || !rawUrl) return null;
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

function getDriveKindPresentation(kind: string, mimeType: string) {
  if (kind === "gdrive_doc" || mimeType === "application/vnd.google-apps.document") {
    return {
      label: "Google Docs",
      icon: FileText,
      border: "border-l-blue-500",
      badge: "bg-blue-500/15 text-blue-600 dark:text-blue-300 border-blue-500/30",
      iconClass: "text-blue-500 dark:text-blue-400",
    };
  }
  if (kind === "gdrive_sheet" || mimeType === "application/vnd.google-apps.spreadsheet") {
    return {
      label: "Google Sheets",
      icon: Table2,
      border: "border-l-emerald-500",
      badge: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
      iconClass: "text-emerald-500 dark:text-emerald-400",
    };
  }
  if (kind === "gdrive_slides" || mimeType === "application/vnd.google-apps.presentation") {
    return {
      label: "Google Slides",
      icon: Presentation,
      border: "border-l-amber-500",
      badge: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30",
      iconClass: "text-amber-500 dark:text-amber-400",
    };
  }
  return {
    label: "Google Drive",
    icon: HardDrive,
    border: "border-l-indigo-500",
    badge: "bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 border-indigo-500/30",
    iconClass: "text-indigo-500 dark:text-indigo-400",
  };
}

export function GoogleDriveUnfurlCard({ unfurl }: { unfurl: MessageUnfurlDto }) {
  const metadata = unfurl.metadata ?? {};
  const mimeType = typeof metadata.mimeType === "string" ? metadata.mimeType : "";
  const presentation = getDriveKindPresentation(unfurl.kind, mimeType);
  const TypeIcon = presentation.icon;

  const safeWebViewUrl = getSafeExternalUrl(metadata.webViewLink) ?? getSafeExternalUrl(unfurl.url);
  const safeThumbnailUrl = getSafeExternalUrl(metadata.thumbnailLink);
  const safeIconUrl = getSafeExternalUrl(metadata.iconUrl);
  const mimeBadge = mimeType || unfurl.subtitle || presentation.label;

  return (
    <article
      data-testid="gdrive-unfurl-card"
      className={`mt-2 max-w-2xl rounded-lg border border-[var(--border-hairline)] border-l-4 ${presentation.border} bg-[var(--bg-elevated)] p-3.5 text-xs shadow-xs`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-white/[0.04] border border-[var(--border-hairline)] font-semibold text-[var(--text-primary)]">
              {safeIconUrl ? (
                <img src={safeIconUrl} alt="" className="h-3.5 w-3.5 object-contain" />
              ) : (
                <TypeIcon className={`h-3.5 w-3.5 ${presentation.iconClass}`} aria-hidden="true" />
              )}
              <span>{presentation.label}</span>
            </span>

            <span
              className={`px-2 py-0.5 rounded-full font-mono text-[10.5px] border truncate max-w-[260px] ${presentation.badge}`}
              title={mimeBadge}
            >
              {mimeBadge}
            </span>
          </div>

          <h4 className="text-[13.5px] font-semibold text-[var(--text-primary)] break-words">
            {unfurl.title}
          </h4>

          {safeWebViewUrl && (
            <div className="pt-0.5">
              <a
                href={safeWebViewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--bg-canvas)] hover:bg-[var(--bg-hover)] border border-[var(--border-hairline)] text-[11.5px] font-medium text-indigo-500 dark:text-indigo-300 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <span>Open in Google Drive</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
          )}
        </div>

        {safeThumbnailUrl && (
          <div className="shrink-0 w-24 h-16 rounded-md overflow-hidden border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
            <img
              src={safeThumbnailUrl}
              alt={`${unfurl.title} preview`}
              loading="lazy"
              className="w-full h-full object-cover"
            />
          </div>
        )}
      </div>
    </article>
  );
}
