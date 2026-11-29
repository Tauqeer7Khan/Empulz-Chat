import type { Pool } from "pg";
import {
  GDRIVE_UNFURL_QUEUE_NAME,
  MAX_GDRIVE_UNFURLS_PER_MESSAGE,
  gdriveUnfurlJobSchema,
  googleDriveLinkUnfurlSchema,
  type GDriveUnfurlJobPayload,
  type GDriveUnfurlTargetKind,
  type GoogleDriveLinkUnfurlDto,
  type LinkUnfurlProvider,
  type MessageUnfurlDto,
} from "@empulz/shared";
import type { DatabaseDependency, ValkeyDependency } from "../app.js";
import { publishWorkspaceEvent, type EventLogger } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";
import {
  DEFAULT_GITHUB_TIMEOUT_MS,
  MAX_GITHUB_RESPONSE_BYTES,
  NonAllowlistedHostError,
  readBoundedResponseText,
} from "./github-fetcher.js";

const DRIVE_API_HOST = "www.googleapis.com" as const;
const ALLOWED_GDRIVE_HOSTS = new Set<string>([
  DRIVE_API_HOST,
  "drive.google.com",
  "docs.google.com",
]);

const FILE_ID_REGEX = /^[A-Za-z0-9_-]{8,128}$/;
const URL_SCAN_REGEX = /https?:\/\/[^\s<>"'`)]+/gi;

export interface GDriveTarget {
  canonicalUrl: string;
  fileId: string;
  kind: GDriveUnfurlTargetKind;
  defaultMimeType: string;
  humanKindLabel: string;
}

export interface GDriveLogger extends EventLogger {
  warn?: (obj: unknown, msg: string) => void;
}

export interface ProcessGoogleDriveUnfurlDeps {
  db: Pool | DatabaseDependency;
  valkey: ValkeyDependency;
  apiKey?: string;
  fetchImpl?: typeof fetch;
  logger?: GDriveLogger;
}

interface GoogleDriveApiFileResponse {
  id?: string;
  name?: string;
  mimeType?: string;
  iconLink?: string;
  webViewLink?: string;
  thumbnailLink?: string;
}

interface UnfurlDbRow {
  id: string;
  message_id: string;
  url: string;
  provider: LinkUnfurlProvider;
  kind: MessageUnfurlDto["kind"];
  title: string;
  subtitle: string | null;
  state: string | null;
  metadata: Record<string, unknown>;
  fetched_at: Date;
}

function stripTrailingPunctuation(raw: string): string {
  return raw.replace(/[.,;:!?'"`]+$/, "");
}

function getKindMeta(docType: "file" | "document" | "spreadsheets" | "presentation"): {
  kind: GDriveUnfurlTargetKind;
  defaultMimeType: string;
  humanKindLabel: string;
} {
  if (docType === "document") {
    return {
      kind: "gdrive_doc",
      defaultMimeType: "application/vnd.google-apps.document",
      humanKindLabel: "Google Docs",
    };
  }
  if (docType === "spreadsheets") {
    return {
      kind: "gdrive_sheet",
      defaultMimeType: "application/vnd.google-apps.spreadsheet",
      humanKindLabel: "Google Sheets",
    };
  }
  if (docType === "presentation") {
    return {
      kind: "gdrive_slides",
      defaultMimeType: "application/vnd.google-apps.presentation",
      humanKindLabel: "Google Slides",
    };
  }
  return {
    kind: "gdrive_file",
    defaultMimeType: "application/vnd.google-apps.file",
    humanKindLabel: "Google Drive",
  };
}

function labelForMimeType(mimeType: string, fallback: string): string {
  if (mimeType === "application/vnd.google-apps.document") return "Google Docs";
  if (mimeType === "application/vnd.google-apps.spreadsheet") return "Google Sheets";
  if (mimeType === "application/vnd.google-apps.presentation") return "Google Slides";
  if (mimeType === "application/pdf") return "PDF Document";
  if (mimeType.startsWith("image/")) return "Image";
  return fallback;
}

/**
 * Validates that a URL targets only allowlisted Google Drive / Docs / Google APIs hosts over HTTPS.
 */
export function assertAllowlistedGoogleDriveUrl(rawUrl: string): URL {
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
    throw new NonAllowlistedHostError("Only https:// protocol is allowed for Google Drive fetches");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new NonAllowlistedHostError("URL credentials are forbidden");
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!ALLOWED_GDRIVE_HOSTS.has(hostname)) {
    throw new NonAllowlistedHostError(`Host '${parsed.hostname}' is not allowlisted`);
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    throw new NonAllowlistedHostError(`Port '${parsed.port}' is not allowlisted`);
  }

  return parsed;
}

/**
 * Parses a Drive or Docs URL into a canonical Google Drive unfurl target.
 */
export function parseGoogleDriveTargetUrl(rawUrl: string): GDriveTarget | null {
  const cleaned = stripTrailingPunctuation(rawUrl);
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" || parsed.username !== "" || parsed.password !== "") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = parsed.pathname.split("/").filter(Boolean);

  if (host === "drive.google.com") {
    // /file/d/:id/...
    const dIdx = segments.indexOf("d");
    if (segments[0] === "file" && dIdx === 1 && segments[2] && FILE_ID_REGEX.test(segments[2])) {
      const fileId = segments[2];
      const meta = getKindMeta("file");
      return {
        canonicalUrl: `https://drive.google.com/file/d/${fileId}/view`,
        fileId,
        ...meta,
      };
    }
    return null;
  }

  if (host === "docs.google.com") {
    // /document/d/:id/... | /spreadsheets/d/:id/... | /presentation/d/:id/...
    // Also support optional /u/:num/ before /d/:id
    const docType = segments[0];
    if (docType !== "document" && docType !== "spreadsheets" && docType !== "presentation") {
      return null;
    }
    const dIdx = segments.indexOf("d");
    if (dIdx < 1 || dIdx > 3) return null;
    const fileId = segments[dIdx + 1];
    if (!fileId || !FILE_ID_REGEX.test(fileId)) {
      return null;
    }
    const meta = getKindMeta(docType);
    return {
      canonicalUrl: `https://docs.google.com/${docType}/d/${fileId}/edit`,
      fileId,
      ...meta,
    };
  }

  return null;
}

/**
 * Extracts up to 3 unique canonical Google Drive / Docs URLs from a message body.
 */
export function extractGoogleDriveTargets(body: string): GDriveTarget[] {
  const matches = body.match(URL_SCAN_REGEX);
  if (!matches) return [];

  const seen = new Set<string>();
  const targets: GDriveTarget[] = [];

  for (const raw of matches) {
    const target = parseGoogleDriveTargetUrl(raw);
    if (!target || seen.has(target.canonicalUrl)) continue;
    seen.add(target.canonicalUrl);
    targets.push(target);
    if (targets.length >= MAX_GDRIVE_UNFURLS_PER_MESSAGE) break;
  }

  return targets;
}

async function fetchAllowlistedBounded(
  rawUrl: string,
  accept: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; ok: boolean; bodyText: string }> {
  const url = assertAllowlistedGoogleDriveUrl(rawUrl);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), DEFAULT_GITHUB_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: "GET",
      headers: {
        Accept: accept,
        "User-Agent": "EmpulzChat/1.0",
      },
      redirect: "error",
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeoutId);
  }

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel?.();
    throw new NonAllowlistedHostError("HTTP redirects are forbidden for Google Drive fetches");
  }

  const bodyText = await readBoundedResponseText(response, MAX_GITHUB_RESPONSE_BYTES);
  return { status: response.status, ok: response.ok, bodyText };
}

function decodeBasicHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractMetaContent(html: string, property: string): string | null {
  const propPattern = new RegExp(
    `<meta[^>]+(?:property|name)=["']${property}["'][^>]+content=["']([^"']+)["']`,
    "i",
  );
  const match = propPattern.exec(html);
  if (match?.[1]) return decodeBasicHtmlEntities(match[1].trim());

  const revPattern = new RegExp(
    `<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${property}["']`,
    "i",
  );
  const revMatch = revPattern.exec(html);
  return revMatch?.[1] ? decodeBasicHtmlEntities(revMatch[1].trim()) : null;
}

function extractHtmlTitle(html: string): string | null {
  const match = /<title[^>]*>([^<]+)<\/title>/i.exec(html);
  return match?.[1] ? decodeBasicHtmlEntities(match[1].trim()) : null;
}

function cleanGoogleTitle(rawTitle: string): string {
  return rawTitle.replace(/\s*-\s*Google\s+(Docs|Sheets|Slides|Drive)\s*$/i, "").trim();
}

function toSafeHttpsUrl(raw: string | undefined | null): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Fetches Google Drive metadata via Drive v3 API (if API key configured) or SSRF-safe OpenGraph fallback.
 */
export async function fetchGoogleDriveMetadata(
  target: GDriveTarget,
  opts: { apiKey?: string; fetchImpl?: typeof fetch } = {},
): Promise<GoogleDriveLinkUnfurlDto> {
  const fetchFn = opts.fetchImpl ?? fetch;

  if (opts.apiKey) {
    const apiUrl = `https://${DRIVE_API_HOST}/drive/v3/files/${encodeURIComponent(
      target.fileId,
    )}?fields=id,name,mimeType,iconLink,webViewLink,thumbnailLink&supportsAllDrives=true&key=${encodeURIComponent(
      opts.apiKey,
    )}`;
    const apiRes = await fetchAllowlistedBounded(apiUrl, "application/json", fetchFn);
    if (apiRes.ok) {
      const json = JSON.parse(apiRes.bodyText) as GoogleDriveApiFileResponse;
      if (json.name) {
        return googleDriveLinkUnfurlSchema.parse({
          fileId: json.id ?? target.fileId,
          title: json.name,
          mimeType: json.mimeType ?? target.defaultMimeType,
          iconUrl: toSafeHttpsUrl(json.iconLink),
          webViewLink: toSafeHttpsUrl(json.webViewLink) ?? target.canonicalUrl,
          thumbnailLink: toSafeHttpsUrl(json.thumbnailLink),
        });
      }
    }
  }

  // OpenGraph public-link fallback
  const pageRes = await fetchAllowlistedBounded(target.canonicalUrl, "text/html", fetchFn);
  if (!pageRes.ok) {
    throw new Error(`Google Drive public preview returned HTTP ${pageRes.status}`);
  }

  const rawOgTitle =
    extractMetaContent(pageRes.bodyText, "og:title") ?? extractHtmlTitle(pageRes.bodyText);
  if (!rawOgTitle) {
    throw new Error("Google Drive page did not expose an accessible title");
  }

  const lower = rawOgTitle.toLowerCase();
  if (lower.includes("sign in") || lower.includes("access denied")) {
    throw new Error("Google Drive link requires authentication");
  }

  const cleanedTitle = cleanGoogleTitle(rawOgTitle) || `${target.humanKindLabel} Document`;
  const ogImage = toSafeHttpsUrl(extractMetaContent(pageRes.bodyText, "og:image"));

  return googleDriveLinkUnfurlSchema.parse({
    fileId: target.fileId,
    title: cleanedTitle,
    mimeType: target.defaultMimeType,
    iconUrl: null,
    webViewLink: target.canonicalUrl,
    thumbnailLink: ogImage,
  });
}

function mapUnfurlRow(row: UnfurlDbRow): MessageUnfurlDto {
  return {
    id: row.id,
    messageId: row.message_id,
    url: row.url,
    provider: row.provider ?? "gdrive",
    kind: row.kind,
    title: row.title,
    subtitle: row.subtitle,
    state: row.state,
    metadata: row.metadata ?? {},
    fetchedAt: row.fetched_at instanceof Date ? row.fetched_at.toISOString() : row.fetched_at,
  };
}

/**
 * BullMQ worker processor for `gdrive-unfurl` jobs: fetches Drive metadata outside DB tx,
 * persists to `link_unfurls` with `provider = 'gdrive'`, and broadcasts `message.unfurl`.
 */
export async function processGoogleDriveUnfurlJob(
  rawPayload: GDriveUnfurlJobPayload,
  deps: ProcessGoogleDriveUnfurlDeps,
): Promise<MessageUnfurlDto[]> {
  const payload = gdriveUnfurlJobSchema.parse(rawPayload);
  const targets = extractGoogleDriveTargets(payload.urls.join(" "));
  if (targets.length === 0) {
    return [];
  }

  const pool = deps.db as Pool;

  const preflight = await withTenantContext(
    pool,
    { workspaceId: payload.workspaceId, userId: payload.authorId },
    async (_tx, client) => {
      const msgRes = await client.query<{ id: string }>(
        `SELECT id FROM messages WHERE id = $1 AND channel_id = $2 AND deleted_at IS NULL`,
        [payload.messageId, payload.channelId],
      );
      return { skip: msgRes.rows.length === 0 };
    },
  );

  if (preflight.skip) {
    return [];
  }

  const settled = await Promise.allSettled(
    targets.map(async (target) => ({
      target,
      meta: await fetchGoogleDriveMetadata(target, {
        apiKey: deps.apiKey,
        fetchImpl: deps.fetchImpl,
      }),
    })),
  );

  const succeeded: Array<{ target: GDriveTarget; meta: GoogleDriveLinkUnfurlDto }> = [];
  for (let i = 0; i < settled.length; i++) {
    const outcome = settled[i]!;
    if (outcome.status === "fulfilled") {
      succeeded.push(outcome.value);
    } else {
      deps.logger?.warn?.(
        {
          queue: GDRIVE_UNFURL_QUEUE_NAME,
          url: targets[i]?.canonicalUrl,
          reason: outcome.reason instanceof Error ? outcome.reason.message : "Unknown error",
        },
        "Google Drive unfurl fetch failed for target URL",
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

      for (const { target, meta } of succeeded) {
        const subtitle = labelForMimeType(meta.mimeType, target.humanKindLabel);
        await client.query(
          `INSERT INTO link_unfurls (
             message_id, channel_id, workspace_id, url, provider, kind, title, subtitle, state, metadata
           ) VALUES ($1, $2, $3, $4, 'gdrive', $5, $6, $7, NULL, $8::jsonb)
           ON CONFLICT (message_id, url)
           DO UPDATE SET
             provider = 'gdrive',
             kind = EXCLUDED.kind,
             title = EXCLUDED.title,
             subtitle = EXCLUDED.subtitle,
             state = NULL,
             metadata = EXCLUDED.metadata,
             fetched_at = now()`,
          [
            payload.messageId,
            payload.channelId,
            payload.workspaceId,
            target.canonicalUrl,
            target.kind,
            meta.title,
            subtitle,
            JSON.stringify(meta),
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
