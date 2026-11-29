import { z } from "zod";

export const SEARCH_HAS_FILTERS = ["file", "image", "link"] as const;

export const searchHasFilterSchema = z.enum(SEARCH_HAS_FILTERS);
export type SearchHasFilter = z.infer<typeof searchHasFilterSchema>;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Validates strict YYYY-MM-DD calendar dates (rejecting rollovers like 2026-02-30).
 */
export function isValidIsoCalendarDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === day
  );
}

export const isoDateStringSchema = z
  .string()
  .regex(ISO_DATE_RE, "Expected YYYY-MM-DD date")
  .refine(isValidIsoCalendarDate, "Invalid calendar date");

export const parsedSearchQuerySchema = z.object({
  channelFilter: z.string().min(1).optional(),
  authorFilter: z.string().min(1).optional(),
  hasFilter: searchHasFilterSchema.optional(),
  beforeDate: isoDateStringSchema.optional(),
  afterDate: isoDateStringSchema.optional(),
  textQuery: z.string(),
});

export interface ParsedSearchQuery {
  channelFilter?: string;
  authorFilter?: string;
  hasFilter?: SearchHasFilter;
  beforeDate?: string;
  afterDate?: string;
  textQuery: string;
}
