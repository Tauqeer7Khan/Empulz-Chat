import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EXPECTED_MIGRATION_COUNT } from "../db/migrate-prod.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe("migrate-prod EXPECTED_MIGRATION_COUNT", () => {
  it("matches the number of entries in apps/api/drizzle/meta/_journal.json", () => {
    const journalPath = path.resolve(__dirname, "../../drizzle/meta/_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalPath, "utf8")) as {
      entries: Array<{ idx: number; tag: string }>;
    };
    expect(EXPECTED_MIGRATION_COUNT).toBe(journal.entries.length);
  });
});
