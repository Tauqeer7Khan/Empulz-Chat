import { describe, expect, it } from "vitest";
import { parseSearchQuery } from "./query-parser.js";
import { parsedSearchQuerySchema } from "./schemas.js";

describe("parseSearchQuery", () => {
  it("extracts channel filters (in:#name, in:name, in:<uuid>)", () => {
    expect(parseSearchQuery("in:#engineering deploy")).toEqual({
      channelFilter: "engineering",
      textQuery: "deploy",
    });

    expect(parseSearchQuery("IN:general outage")).toEqual({
      channelFilter: "general",
      textQuery: "outage",
    });

    const channelUuid = "01936b8e-7c00-7000-8000-000000000010";
    expect(parseSearchQuery(`in:${channelUuid} migration`)).toEqual({
      channelFilter: channelUuid,
      textQuery: "migration",
    });
  });

  it("extracts author filters (from:@username, from:<uuid>, quoted names)", () => {
    expect(parseSearchQuery("from:@alice rollback")).toEqual({
      authorFilter: "alice",
      textQuery: "rollback",
    });

    expect(parseSearchQuery('FROM:@"Alice Chen" postmortem')).toEqual({
      authorFilter: "Alice Chen",
      textQuery: "postmortem",
    });

    const userUuid = "01936b8e-7c00-7000-8000-000000000099";
    expect(parseSearchQuery(`from:${userUuid} status`)).toEqual({
      authorFilter: userUuid,
      textQuery: "status",
    });
  });

  it("extracts has:file, has:image, has:link and ignores unknown has: values", () => {
    expect(parseSearchQuery("has:file quarterly")).toEqual({
      hasFilter: "file",
      textQuery: "quarterly",
    });
    expect(parseSearchQuery("HAS:Image diagram")).toEqual({
      hasFilter: "image",
      textQuery: "diagram",
    });
    expect(parseSearchQuery("has:link github")).toEqual({
      hasFilter: "link",
      textQuery: "github",
    });
    expect(parseSearchQuery("has:video demo")).toEqual({
      textQuery: "has:video demo",
    });
  });

  it("extracts valid before: and after: ISO calendar dates and ignores invalid dates", () => {
    expect(parseSearchQuery("after:2026-11-01 before:2026-11-30 incident")).toEqual({
      afterDate: "2026-11-01",
      beforeDate: "2026-11-30",
      textQuery: "incident",
    });

    expect(parseSearchQuery("before:2026-02-30 after:not-a-date deploy")).toEqual({
      textQuery: "before:2026-02-30 after:not-a-date deploy",
    });
  });

  it("handles combined operators, quoted phrases, URLs, and pure-operator queries", () => {
    const combined = parseSearchQuery(
      'in:#release from:@bob has:link after:2026-01-15 before:2026-12-01 "database migration" https://github.com/org/repo',
    );
    expect(combined).toEqual({
      channelFilter: "release",
      authorFilter: "bob",
      hasFilter: "link",
      afterDate: "2026-01-15",
      beforeDate: "2026-12-01",
      textQuery: '"database migration" https://github.com/org/repo',
    });
    expect(parsedSearchQuerySchema.parse(combined)).toEqual(combined);

    expect(parseSearchQuery("in:#general has:file")).toEqual({
      channelFilter: "general",
      hasFilter: "file",
      textQuery: "",
    });

    expect(parseSearchQuery("   ")).toEqual({ textQuery: "" });
  });
});
