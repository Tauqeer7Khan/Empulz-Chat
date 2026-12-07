import crypto from "node:crypto";
import type { Redis } from "ioredis";

export interface GifItemDto {
  id: string;
  title: string;
  previewUrl: string;
  originalUrl: string;
  width: number;
  height: number;
}

export interface GifProviderOptions {
  giphyApiKey?: string;
  tenorApiKey?: string;
  fetchImpl?: typeof fetch;
}

interface CuratedGifEntry extends GifItemDto {
  tags: string[];
}

const CURATED_SAFE_GIFS: readonly CuratedGifEntry[] = [
  {
    id: "curated-applause-1",
    title: "Standing Ovation Applause",
    previewUrl: "https://media.giphy.com/media/l4q8cJzGdR9J8w3hS/200w.webp",
    originalUrl: "https://media.giphy.com/media/l4q8cJzGdR9J8w3hS/giphy.gif",
    width: 480,
    height: 270,
    tags: ["applause", "clap", "congrats", "reactions", "bravo"],
  },
  {
    id: "curated-celebrate-1",
    title: "Party Celebration Confetti",
    previewUrl: "https://media.giphy.com/media/g9582DNuQppxC/200w.webp",
    originalUrl: "https://media.giphy.com/media/g9582DNuQppxC/giphy.gif",
    width: 480,
    height: 360,
    tags: ["celebrate", "party", "cheers", "congrats", "reactions"],
  },
  {
    id: "curated-shrug-1",
    title: "Shrug Idk",
    previewUrl: "https://media.giphy.com/media/jPAdK8Nfzzwt2/200w.webp",
    originalUrl: "https://media.giphy.com/media/jPAdK8Nfzzwt2/giphy.gif",
    width: 480,
    height: 360,
    tags: ["shrug", "idk", "whatever", "reactions"],
  },
  {
    id: "curated-thinking-1",
    title: "Deep Thinking Hmm",
    previewUrl: "https://media.giphy.com/media/a5viI92PAF89q/200w.webp",
    originalUrl: "https://media.giphy.com/media/a5viI92PAF89q/giphy.gif",
    width: 480,
    height: 360,
    tags: ["thinking", "hmm", "wonder", "reactions"],
  },
  {
    id: "curated-party-1",
    title: "Dance Party Time",
    previewUrl: "https://media.giphy.com/media/l0MYt5jPR6QX5pnqM/200w.webp",
    originalUrl: "https://media.giphy.com/media/l0MYt5jPR6QX5pnqM/giphy.gif",
    width: 480,
    height: 270,
    tags: ["party", "dance", "celebrate", "friday"],
  },
  {
    id: "curated-rocket-1",
    title: "Rocket Ship Launch",
    previewUrl: "https://media.giphy.com/media/mi6DsSSNKDbUY/200w.webp",
    originalUrl: "https://media.giphy.com/media/mi6DsSSNKDbUY/giphy.gif",
    width: 480,
    height: 270,
    tags: ["rocket", "launch", "ship", "deploy", "celebrate"],
  },
  {
    id: "curated-thumbsup-1",
    title: "Thumbs Up Approved",
    previewUrl: "https://media.giphy.com/media/111ebonMs90YLu/200w.webp",
    originalUrl: "https://media.giphy.com/media/111ebonMs90YLu/giphy.gif",
    width: 480,
    height: 360,
    tags: ["thumbsup", "ok", "approved", "yes", "reactions"],
  },
  {
    id: "curated-mindblown-1",
    title: "Mind Blown Wow",
    previewUrl: "https://media.giphy.com/media/xT0xeJpnrWC4XWblEk/200w.webp",
    originalUrl: "https://media.giphy.com/media/xT0xeJpnrWC4XWblEk/giphy.gif",
    width: 480,
    height: 360,
    tags: ["mindblown", "wow", "amazing", "reactions"],
  },
  {
    id: "curated-coffee-1",
    title: "Morning Coffee Cheers",
    previewUrl: "https://media.giphy.com/media/3oriO04qxVReM5rJEA/200w.webp",
    originalUrl: "https://media.giphy.com/media/3oriO04qxVReM5rJEA/giphy.gif",
    width: 480,
    height: 480,
    tags: ["coffee", "morning", "work", "reactions"],
  },
  {
    id: "curated-clap-2",
    title: "Slow Clap Bravo",
    previewUrl: "https://media.giphy.com/media/QTAVEex4ANH1pcdg16/200w.webp",
    originalUrl: "https://media.giphy.com/media/QTAVEex4ANH1pcdg16/giphy.gif",
    width: 480,
    height: 270,
    tags: ["applause", "clap", "bravo", "reactions"],
  },
];

const TRENDING_CACHE_KEY = "gif:trending";
const TRENDING_TTL_SECONDS = 1_800;
const SEARCH_TTL_SECONDS = 900;
const PROVIDER_TIMEOUT_MS = 3_000;

function toPublicGifItem(entry: CuratedGifEntry): GifItemDto {
  return {
    id: entry.id,
    title: entry.title,
    previewUrl: entry.previewUrl,
    originalUrl: entry.originalUrl,
    width: entry.width,
    height: entry.height,
  };
}

function clampLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 20;
  return Math.max(1, Math.min(50, Math.floor(limit)));
}

function normalizeGiphyResults(data: unknown): GifItemDto[] {
  const items = (data as { data?: unknown[] } | null)?.data;
  if (!Array.isArray(items)) return [];

  const out: GifItemDto[] = [];
  for (const raw of items) {
    const item = raw as {
      id?: string;
      title?: string;
      images?: {
        fixed_width_small?: { webp?: string; url?: string; width?: string; height?: string };
        fixed_width?: { webp?: string; url?: string; width?: string; height?: string };
        original?: { url?: string; width?: string; height?: string };
      };
    };
    const originalUrl = item.images?.original?.url;
    const preview = item.images?.fixed_width_small ?? item.images?.fixed_width;
    const previewUrl = preview?.webp ?? preview?.url ?? originalUrl;
    if (!item.id || !originalUrl || !previewUrl) continue;

    out.push({
      id: item.id,
      title: (item.title ?? "GIF").trim() || "GIF",
      previewUrl,
      originalUrl,
      width: Number(item.images?.original?.width ?? preview?.width ?? 480) || 480,
      height: Number(item.images?.original?.height ?? preview?.height ?? 360) || 360,
    });
  }
  return out;
}

function normalizeTenorResults(data: unknown): GifItemDto[] {
  const items = (data as { results?: unknown[] } | null)?.results;
  if (!Array.isArray(items)) return [];

  const out: GifItemDto[] = [];
  for (const raw of items) {
    const item = raw as {
      id?: string;
      content_description?: string;
      media_formats?: {
        tinygif?: { url?: string; dims?: [number, number] };
        nanogif?: { url?: string; dims?: [number, number] };
        gif?: { url?: string; dims?: [number, number] };
      };
    };
    const originalUrl = item.media_formats?.gif?.url;
    const preview = item.media_formats?.tinygif ?? item.media_formats?.nanogif;
    const previewUrl = preview?.url ?? originalUrl;
    if (!item.id || !originalUrl || !previewUrl) continue;

    const dims = item.media_formats?.gif?.dims ?? preview?.dims ?? [480, 360];
    out.push({
      id: item.id,
      title: (item.content_description ?? "GIF").trim() || "GIF",
      previewUrl,
      originalUrl,
      width: dims[0] ?? 480,
      height: dims[1] ?? 360,
    });
  }
  return out;
}

async function fetchExternalGifs(
  mode: "trending" | "search",
  query: string,
  options?: GifProviderOptions,
): Promise<GifItemDto[] | null> {
  const giphyKey = options?.giphyApiKey ?? process.env.GIPHY_API_KEY;
  const tenorKey = options?.tenorApiKey ?? process.env.TENOR_API_KEY;
  const fetchFn = options?.fetchImpl ?? fetch;

  if (giphyKey) {
    try {
      const url =
        mode === "trending"
          ? `https://api.giphy.com/v1/gifs/trending?api_key=${encodeURIComponent(giphyKey)}&limit=50&rating=pg-13`
          : `https://api.giphy.com/v1/gifs/search?api_key=${encodeURIComponent(giphyKey)}&q=${encodeURIComponent(query)}&limit=50&rating=pg-13`;
      const res = await fetchFn(url, { signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
      if (res.ok) {
        const parsed = normalizeGiphyResults(await res.json());
        if (parsed.length > 0) return parsed;
      }
    } catch {
      // Fall through to Tenor or curated fallback
    }
  }

  if (tenorKey) {
    try {
      const url =
        mode === "trending"
          ? `https://tenor.googleapis.com/v2/featured?key=${encodeURIComponent(tenorKey)}&limit=50&contentfilter=medium`
          : `https://tenor.googleapis.com/v2/search?key=${encodeURIComponent(tenorKey)}&q=${encodeURIComponent(query)}&limit=50&contentfilter=medium`;
      const res = await fetchFn(url, { signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
      if (res.ok) {
        const parsed = normalizeTenorResults(await res.json());
        if (parsed.length > 0) return parsed;
      }
    } catch {
      // Fall through to curated fallback
    }
  }

  return null;
}

async function readCachedGifs(
  valkey: Pick<Redis, "get"> | null | undefined,
  key: string,
): Promise<GifItemDto[] | null> {
  if (!valkey) return null;
  try {
    const raw = await valkey.get(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as GifItemDto[]) : null;
  } catch {
    return null;
  }
}

async function writeCachedGifs(
  valkey: Pick<Redis, "set"> | null | undefined,
  key: string,
  ttlSeconds: number,
  items: GifItemDto[],
): Promise<void> {
  if (!valkey || items.length === 0) return;
  try {
    await valkey.set(key, JSON.stringify(items), "EX", ttlSeconds);
  } catch {
    // Non-fatal cache write failure
  }
}

/**
 * Fetches trending GIFs via Valkey cache -> Giphy/Tenor privacy proxy -> curated safe fallback.
 */
export async function getTrendingGifs(
  valkey: Pick<Redis, "get" | "set"> | null | undefined,
  limit = 20,
  options?: GifProviderOptions,
): Promise<GifItemDto[]> {
  const safeLimit = clampLimit(limit);

  const cached = await readCachedGifs(valkey, TRENDING_CACHE_KEY);
  if (cached && cached.length > 0) {
    return cached.slice(0, safeLimit);
  }

  const external = await fetchExternalGifs("trending", "", options);
  if (external && external.length > 0) {
    await writeCachedGifs(valkey, TRENDING_CACHE_KEY, TRENDING_TTL_SECONDS, external);
    return external.slice(0, safeLimit);
  }

  const fallback = CURATED_SAFE_GIFS.map(toPublicGifItem);
  await writeCachedGifs(valkey, TRENDING_CACHE_KEY, TRENDING_TTL_SECONDS, fallback);
  return fallback.slice(0, safeLimit);
}

/**
 * Searches GIFs via Valkey cache -> Giphy/Tenor privacy proxy -> curated safe fallback.
 */
export async function searchGifs(
  valkey: Pick<Redis, "get" | "set"> | null | undefined,
  query: string,
  limit = 20,
  options?: GifProviderOptions,
): Promise<GifItemDto[]> {
  const normalizedQuery = query.trim().toLowerCase();
  if (!normalizedQuery) {
    return getTrendingGifs(valkey, limit, options);
  }

  const safeLimit = clampLimit(limit);
  const queryHash = crypto.createHash("sha256").update(normalizedQuery).digest("hex").slice(0, 16);
  const cacheKey = `gif:search:${queryHash}`;

  const cached = await readCachedGifs(valkey, cacheKey);
  if (cached && cached.length > 0) {
    return cached.slice(0, safeLimit);
  }

  const external = await fetchExternalGifs("search", normalizedQuery, options);
  if (external && external.length > 0) {
    await writeCachedGifs(valkey, cacheKey, SEARCH_TTL_SECONDS, external);
    return external.slice(0, safeLimit);
  }

  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  const matched = CURATED_SAFE_GIFS.filter((entry) => {
    const haystack = `${entry.title.toLowerCase()} ${entry.tags.join(" ")}`;
    return tokens.some((t) => haystack.includes(t));
  }).map(toPublicGifItem);

  const result = matched.length > 0 ? matched : [];
  if (result.length > 0) {
    await writeCachedGifs(valkey, cacheKey, SEARCH_TTL_SECONDS, result);
  }
  return result.slice(0, safeLimit);
}
