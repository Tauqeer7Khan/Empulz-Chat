import dns from "node:dns/promises";
import net from "node:net";
import type { Pool } from "pg";
import {
  MAX_UNFURLS_PER_MESSAGE,
  genericUnfurlJobSchema,
  type GenericUnfurlJobPayload,
  type MessageUnfurlDto,
} from "@empulz/shared";
import type { DatabaseDependency, ValkeyDependency } from "../app.js";
import { publishWorkspaceEvent, type EventLogger } from "../realtime/events.js";
import { withTenantContext } from "../security/rls-context.js";

export const UNFURL_FETCH_TIMEOUT_MS = 3_000;
export const UNFURL_MAX_RESPONSE_BYTES = 1_048_576; // 1 MB
export const UNFURL_MAX_REDIRECT_HOPS = 3;

export class SsrfBlockedError extends Error {
  readonly code = "SSRF_BLOCKED";
  readonly statusCode = 422;

  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

export interface GenericUnfurlMetadata {
  url: string;
  title: string;
  description: string | null;
  image: string | null;
  siteName: string | null;
  favicon: string | null;
}

export type DnsLookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface GenericUnfurlFetchDeps {
  fetchImpl?: typeof fetch;
  dnsLookup?: DnsLookupFn;
}

function ipv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let num = 0;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

function isBlockedIpv4(ip: string): boolean {
  const n = ipv4ToUint32(ip);
  if (n === null) return true;
  const first = (n >>> 24) & 0xff;
  const second = (n >>> 16) & 0xff;

  if (first === 0) return true; // 0.0.0.0/8 ("this" network)
  if (first === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (first === 127) return true; // 127.0.0.0/8 (loopback)
  if (first === 169 && second === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  if (first === 172 && second >= 16 && second <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (first === 192 && second === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (first === 100 && second >= 64 && second <= 127) return true; // 100.64.0.0/10 (CGNAT)
  return false;
}

function isBlockedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase().split("%")[0] ?? "";
  if (normalized === "::" || normalized === "::1") return true;

  // Handle IPv4-mapped IPv6 such as ::ffff:127.0.0.1 or ::ffff:169.254.169.254
  const v4MappedMatch = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (v4MappedMatch && v4MappedMatch[1]) {
    return isBlockedIpv4(v4MappedMatch[1]);
  }

  // fc00::/7 (IPv6 Unique Local Addresses: fc00:: - fdff::)
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true;
  // fe80::/10 (IPv6 link-local: fe80 - febf)
  if (/^fe[89ab]/i.test(normalized)) return true;

  return false;
}

/**
 * Returns true if the given IPv4 or IPv6 address falls within any blocked internal/private/metadata range.
 */
export function isBlockedIpAddress(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, "");
  const version = net.isIP(clean);
  if (version === 4) return isBlockedIpv4(clean);
  if (version === 6) return isBlockedIpv6(clean);
  return true;
}

const defaultDnsLookup: DnsLookupFn = async (hostname) => {
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((r) => ({ address: r.address, family: r.family }));
};

/**
 * Validates URL protocol, hostname, and resolves DNS to ensure no resolved IP is internal/private/metadata.
 */
export async function validateSafeUnfurlUrl(
  rawUrl: string,
  dnsLookup: DnsLookupFn = defaultDnsLookup,
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError("Invalid URL");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new SsrfBlockedError("Only http and https URLs are allowed");
  }

  const hostname = parsed.hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!hostname) {
    throw new SsrfBlockedError("URL hostname is required");
  }

  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new SsrfBlockedError(`Blocked internal hostname: ${hostname}`);
  }

  if (net.isIP(hostname) !== 0) {
    if (isBlockedIpAddress(hostname)) {
      throw new SsrfBlockedError(`Blocked internal IP address: ${hostname}`);
    }
    return parsed;
  }

  let resolved: Array<{ address: string; family: number }>;
  try {
    resolved = await dnsLookup(hostname);
  } catch {
    throw new SsrfBlockedError(`DNS resolution failed for hostname: ${hostname}`);
  }

  if (!resolved || resolved.length === 0) {
    throw new SsrfBlockedError(`DNS resolution returned no addresses for ${hostname}`);
  }

  for (const record of resolved) {
    if (isBlockedIpAddress(record.address)) {
      throw new SsrfBlockedError(
        `Blocked resolved IP address ${record.address} for hostname ${hostname}`,
      );
    }
  }

  return parsed;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .trim();
}

function extractMetaContent(html: string, keys: string[]): string | null {
  const metaTags = html.match(/<meta\b[^>]*>/gi) ?? [];
  for (const tag of metaTags) {
    const attrMatch = tag.match(/(?:property|name)\s*=\s*["']([^"']+)["']/i);
    if (!attrMatch || !attrMatch[1]) continue;
    const attrName = attrMatch[1].toLowerCase();
    if (!keys.includes(attrName)) continue;

    const contentMatch = tag.match(/content\s*=\s*["']([^"']*)["']/i);
    if (contentMatch && contentMatch[1] !== undefined) {
      const value = decodeHtmlEntities(contentMatch[1]);
      if (value) return value;
    }
  }
  return null;
}

function extractFavicon(html: string, baseUrl: URL): string | null {
  const linkTags = html.match(/<link\b[^>]*>/gi) ?? [];
  for (const tag of linkTags) {
    const relMatch = tag.match(/rel\s*=\s*["']([^"']+)["']/i);
    if (!relMatch || !relMatch[1]) continue;
    const rel = relMatch[1].toLowerCase();
    if (!rel.split(/\s+/).includes("icon")) continue;

    const hrefMatch = tag.match(/href\s*=\s*["']([^"']+)["']/i);
    if (hrefMatch && hrefMatch[1]) {
      try {
        return new URL(decodeHtmlEntities(hrefMatch[1]), baseUrl).toString();
      } catch {
        return null;
      }
    }
  }
  return null;
}

function extractTitleTag(html: string): string | null {
  const m = html.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
  if (!m || !m[1]) return null;
  const cleaned = decodeHtmlEntities(m[1].replace(/\s+/g, " "));
  return cleaned || null;
}

async function readResponseWithLimit(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`Response exceeded ${maxBytes} bytes`);
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`Response exceeded ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString("utf8");
}

/**
 * Fetches a URL with strict SSRF DNS/IP validation on every redirect hop (max 3),
 * 3s fetch timeout, 1MB response limit, and parses OpenGraph metadata.
 */
export async function unfurlGenericUrl(
  rawUrl: string,
  deps: GenericUnfurlFetchDeps = {},
): Promise<GenericUnfurlMetadata> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const dnsLookup = deps.dnsLookup ?? defaultDnsLookup;

  let currentUrl = await validateSafeUnfurlUrl(rawUrl, dnsLookup);
  let response: Response | null = null;

  for (let hop = 0; hop <= UNFURL_MAX_REDIRECT_HOPS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UNFURL_FETCH_TIMEOUT_MS);

    try {
      response = await fetchImpl(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": "EmpulzChat-Unfurler/1.0",
          Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location) {
        throw new Error("Redirect response missing Location header");
      }
      if (hop === UNFURL_MAX_REDIRECT_HOPS) {
        throw new SsrfBlockedError(`Exceeded maximum redirect hops (${UNFURL_MAX_REDIRECT_HOPS})`);
      }
      const nextUrl = new URL(location, currentUrl);
      currentUrl = await validateSafeUnfurlUrl(nextUrl.toString(), dnsLookup);
      continue;
    }

    break;
  }

  if (!response || !response.ok) {
    throw new Error(`Failed to fetch URL (${response?.status ?? "no response"})`);
  }

  const html = await readResponseWithLimit(response, UNFURL_MAX_RESPONSE_BYTES);

  const title =
    extractMetaContent(html, ["og:title", "twitter:title"]) ??
    extractTitleTag(html) ??
    currentUrl.hostname;
  const description = extractMetaContent(html, [
    "og:description",
    "twitter:description",
    "description",
  ]);
  const rawImage = extractMetaContent(html, ["og:image", "twitter:image"]);
  let image: string | null = null;
  if (rawImage) {
    try {
      image = new URL(rawImage, currentUrl).toString();
    } catch {
      image = null;
    }
  }
  const siteName = extractMetaContent(html, ["og:site_name"]) ?? currentUrl.hostname;
  const favicon = extractFavicon(html, currentUrl);

  return {
    url: currentUrl.toString(),
    title: title.slice(0, 300),
    description: description ? description.slice(0, 600) : null,
    image,
    siteName: siteName ? siteName.slice(0, 120) : null,
    favicon,
  };
}

export function extractGenericUrls(body: string, excludeHosts: Set<string> = new Set()): string[] {
  const matches = body.match(/https?:\/\/[^\s<>"'`)]+/gi) ?? [];
  const seen = new Set<string>();
  const out: string[] = [];

  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?'"`]+$/, "");
    try {
      const parsed = new URL(cleaned);
      const host = parsed.hostname.toLowerCase();
      if (excludeHosts.has(host)) continue;
      if (!seen.has(parsed.toString())) {
        seen.add(parsed.toString());
        out.push(parsed.toString());
        if (out.length >= MAX_UNFURLS_PER_MESSAGE) break;
      }
    } catch {
      // ignore invalid URLs
    }
  }

  return out;
}

export interface ProcessGenericUnfurlDeps extends GenericUnfurlFetchDeps {
  db: Pool | DatabaseDependency;
  valkey: ValkeyDependency;
  logger?: EventLogger & { warn?: (obj: unknown, msg: string) => void };
}

export async function processGenericUnfurlJob(
  rawPayload: GenericUnfurlJobPayload,
  deps: ProcessGenericUnfurlDeps,
): Promise<MessageUnfurlDto[]> {
  const payload = genericUnfurlJobSchema.parse(rawPayload);
  const pool = deps.db as Pool;
  const created: MessageUnfurlDto[] = [];

  for (const url of payload.urls.slice(0, MAX_UNFURLS_PER_MESSAGE)) {
    try {
      const meta = await unfurlGenericUrl(url, deps);
      const row = await withTenantContext(
        pool,
        { workspaceId: payload.workspaceId, userId: payload.authorId },
        async (_tx, client) => {
          const res = await client.query<{
            id: string;
            message_id: string;
            url: string;
            provider: "generic";
            kind: "generic_link";
            title: string;
            subtitle: string | null;
            state: string | null;
            metadata: Record<string, unknown>;
            fetched_at: Date;
          }>(
            `INSERT INTO link_unfurls (
               message_id, channel_id, workspace_id, url, provider, kind, title, subtitle, state, metadata
             ) VALUES ($1, $2, $3, $4, 'generic', 'generic_link', $5, $6, NULL, $7::jsonb)
             ON CONFLICT (message_id, url) DO NOTHING
             RETURNING id, message_id, url, provider, kind, title, subtitle, state, metadata, fetched_at`,
            [
              payload.messageId,
              payload.channelId,
              payload.workspaceId,
              meta.url,
              meta.title,
              meta.description,
              JSON.stringify({
                image: meta.image,
                siteName: meta.siteName,
                favicon: meta.favicon,
              }),
            ],
          );
          return res.rows[0] ?? null;
        },
      );

      if (row) {
        const dto: MessageUnfurlDto = {
          id: row.id,
          messageId: row.message_id,
          url: row.url,
          provider: row.provider,
          kind: row.kind,
          title: row.title,
          subtitle: row.subtitle,
          state: row.state,
          metadata: row.metadata,
          fetchedAt: row.fetched_at.toISOString(),
        };
        created.push(dto);
      }
    } catch (err) {
      deps.logger?.warn?.(
        { err, url, messageId: payload.messageId },
        "Generic URL unfurl skipped or failed",
      );
    }
  }

  if (created.length > 0) {
    await publishWorkspaceEvent(
      deps.valkey,
      {
        type: "message.unfurl",
        workspaceId: payload.workspaceId,
        channelId: payload.channelId,
        data: {
          messageId: payload.messageId,
          unfurls: created,
        },
      },
      deps.logger,
    );
  }

  return created;
}
