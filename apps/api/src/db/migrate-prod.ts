import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { loadEnvIfPresent } from "./seed.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const EXPECTED_MIGRATION_COUNT = 38;

export async function runProductionMigrations(migrationUrl?: string): Promise<number> {
  loadEnvIfPresent();
  const connectionString = migrationUrl ?? process.env.DATABASE_MIGRATION_URL;
  if (!connectionString) {
    throw new Error(
      "DATABASE_MIGRATION_URL environment variable is required to run production migrations.",
    );
  }

  const client = new pg.Client({ connectionString });
  await client.connect();

  try {
    const db = drizzle(client);
    const migrationsFolder = path.resolve(__dirname, "../../drizzle");
    await migrate(db, { migrationsFolder });

    const res = await client.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM drizzle.__drizzle_migrations`,
    );
    const appliedCount = Number(res.rows[0]?.count ?? "0");
    if (appliedCount !== EXPECTED_MIGRATION_COUNT) {
      throw new Error(
        `Expected ${EXPECTED_MIGRATION_COUNT} applied migrations, found ${appliedCount}`,
      );
    }

    // eslint-disable-next-line no-console
    console.log(
      `Production migrations verified: ${appliedCount}/${EXPECTED_MIGRATION_COUNT} applied from ${migrationsFolder}`,
    );
    return appliedCount;
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runProductionMigrations()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error("Production migration failed:", err);
      process.exit(1);
    });
}
