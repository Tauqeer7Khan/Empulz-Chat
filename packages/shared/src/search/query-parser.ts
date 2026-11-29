import {
  isValidIsoCalendarDate,
  SEARCH_HAS_FILTERS,
  type ParsedSearchQuery,
  type SearchHasFilter,
} from "./schemas.js";

const HAS_FILTER_SET = new Set<string>(SEARCH_HAS_FILTERS);

function stripSurroundingQuotes(value: string): string {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1);
  }
  return value;
}

/**
 * Splits a search query into tokens on whitespace while preserving quoted segments.
 */
function tokenizeSearchInput(raw: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (current.length > 0) {
    tokens.push(current);
  }

  return tokens;
}

/**
 * Extracts structured Slack-style operators (`in:`, `from:`, `has:`, `before:`, `after:`)
 * from a search query string and normalizes the remaining full-text query.
 */
export function parseSearchQuery(rawQuery: string): ParsedSearchQuery {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return { textQuery: "" };
  }

  const parsed: ParsedSearchQuery = { textQuery: "" };
  const textTokens: string[] = [];

  for (const token of tokenizeSearchInput(trimmed)) {
    const colonIdx = token.indexOf(":");
    if (colonIdx <= 0) {
      textTokens.push(token);
      continue;
    }

    const prefix = token.slice(0, colonIdx).toLowerCase();
    const rawValue = token.slice(colonIdx + 1);
    const unquoted = stripSurroundingQuotes(rawValue).trim();

    if (prefix === "in") {
      const channel = unquoted.replace(/^#+/, "").trim();
      if (channel.length > 0) {
        parsed.channelFilter = channel;
        continue;
      }
    } else if (prefix === "from") {
      const afterAt = unquoted.replace(/^@+/, "").trim();
      const author = stripSurroundingQuotes(afterAt).trim();
      if (author.length > 0) {
        parsed.authorFilter = author;
        continue;
      }
    } else if (prefix === "has") {
      const normalized = unquoted.toLowerCase();
      if (HAS_FILTER_SET.has(normalized)) {
        parsed.hasFilter = normalized as SearchHasFilter;
        continue;
      }
    } else if (prefix === "before") {
      if (isValidIsoCalendarDate(unquoted)) {
        parsed.beforeDate = unquoted;
        continue;
      }
    } else if (prefix === "after") {
      if (isValidIsoCalendarDate(unquoted)) {
        parsed.afterDate = unquoted;
        continue;
      }
    }

    textTokens.push(token);
  }

  parsed.textQuery = textTokens.join(" ").trim();
  return parsed;
}
