import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "drizzle-kit";

if (!process.env.DATABASE_MIGRATION_URL) {
  let curr = process.cwd();
  while (curr !== "/") {
    const candidate = path.join(curr, ".env");
    if (fs.existsSync(candidate)) {
      try {
        process.loadEnvFile(candidate);
      } catch {
        // ignore
      }
      break;
    }
    curr = path.dirname(curr);
  }
}

const migrationUrl = process.env.DATABASE_MIGRATION_URL;
if (!migrationUrl) {
  throw new Error(
    "DATABASE_MIGRATION_URL environment variable is required for drizzle.config.ts, but was not set.",
  );
}

export default defineConfig({
  schema: "./src/db/schema/index.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: migrationUrl,
  },
});
